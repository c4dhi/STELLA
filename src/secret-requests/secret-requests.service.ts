import {
  BadRequestException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { SecretRequest, SecretRequestKind } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { EncryptionService } from '../env-var-templates/encryption.service.js';
import {
  EnvVarTemplatesService,
  declaredEnv,
} from '../env-var-templates/env-var-templates.service.js';
import { ConnectorsService } from '../connectors/connectors.service.js';
import { UserMessagesService } from '../user-messages/user-messages.service.js';
import {
  extractEnvVarSettings,
  missingEnvVars,
  secretKeys,
} from '../agent-package/env-var-settings.js';
import { AGENT_TYPE_MANIFEST_SELECT } from '../agents/agent-requirements.js';
import { parseDotenv } from './dotenv.util.js';
import {
  CONNECTOR_TOKEN_KEY,
  ENV_KEY_RE,
  FILLED_OVERRIDE_TTL_MS,
  SECRET_REQUEST_TTL_MS,
  type SecretRequestState,
  hashSecretRequestToken,
  newSecretRequestToken,
  planFill,
  secretRequestState,
} from './secret-request.util.js';

/** A request as its owner's tools see it. Never holds a value. */
export interface SecretRequestSummary {
  secretRequestId: string;
  kind: 'template' | 'connector' | 'deploy';
  envVarTemplateId?: string;
  connectorId?: string;
  agentTypeId?: string;
  keys: string[];
  state: SecretRequestState;
  expiresAt: Date;
  filledAt?: Date;
  filledVia?: string;
  keysSet: string[];
}

/** A new request: the summary plus the token, which is shown once. */
export interface IssuedSecretRequest extends SecretRequestSummary {
  token: string;
}

/** What the link's page shows its owner. Never holds a value. */
export interface SecretRequestPage {
  kind: SecretRequestSummary['kind'];
  targetName: string;
  keys: Array<{ name: string; label?: string; description?: string; required: boolean; isSet: boolean }>;
  state: SecretRequestState;
  expiresAt: Date;
}

/** What a fill or a preview reports. Key names only. */
export interface FillReport {
  keysSet: string[];
  ignored: string[];
  /** Keys a template link saves without having asked for them (custom variables). */
  extra: string[];
  missing: string[];
  problems: string[];
}

export interface FillInput {
  /** Values typed into the page's fields. */
  values?: Record<string, string>;
  /** The text of a .env file. */
  envFile?: string;
  /** For a connector link: which key of the file is the token. */
  key?: string;
}

export interface FillOrigin {
  via: 'browser' | 'upload';
  /** Set for the browser: the logged-in user, who must own the link. */
  userId?: string;
  ip?: string;
  userAgent?: string;
}

const KIND_OUT: Record<SecretRequestKind, SecretRequestSummary['kind']> = {
  TEMPLATE_KEYS: 'template',
  CONNECTOR_TOKEN: 'connector',
  DEPLOY_OVERRIDE: 'deploy',
};

/**
 * Secret request links (#1078): how a secret reaches STELLA without passing
 * through an MCP chat. A tool issues a link; its owner fills it once, in the
 * browser or by uploading a .env file, within SECRET_REQUEST_TTL_MS. The rules
 * live in secret-request.util.ts; this service fetches, calls and persists.
 */
@Injectable()
export class SecretRequestsService {
  private readonly logger = new Logger(SecretRequestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly envVarTemplates: EnvVarTemplatesService,
    private readonly connectors: ConnectorsService,
    private readonly userMessages: UserMessagesService,
  ) {}

  // ---------------------------------------------------------------- issue

  /**
   * A link for keys of a template the user owns. Without `keys`, it asks for
   * the required env vars the template does not hold yet.
   */
  async issueForTemplate(
    userId: string,
    envVarTemplateId: string,
    keys?: string[],
  ): Promise<IssuedSecretRequest> {
    const template = await this.envVarTemplates.findOne(envVarTemplateId, userId);
    let wanted = keys;
    if (!wanted || wanted.length === 0) {
      wanted = await this.missingTemplateSecrets(envVarTemplateId, userId);
      if (wanted.length === 0) {
        throw new BadRequestException(
          `Template ${template.name} holds every env var its agent type requires; name the keys to set`,
        );
      }
    }
    return this.issue(userId, 'TEMPLATE_KEYS', { envVarTemplateId }, this.checkKeys(wanted));
  }

  /** A link for the token of a bearer connector the user owns. */
  async issueForConnector(userId: string, connectorId: string): Promise<IssuedSecretRequest> {
    const connector = await this.connectors.get(connectorId, userId);
    if (connector.authType !== 'bearer') {
      throw new BadRequestException(`Connector ${connector.name} takes no token (authType none)`);
    }
    return this.issue(userId, 'CONNECTOR_TOKEN', { connectorId }, [CONNECTOR_TOKEN_KEY]);
  }

  /**
   * A link for env var overrides one agents_deploy of this agent type takes.
   * Only env vars the type declares: anything undeclared is refused, as the
   * agent platform refuses it everywhere else.
   */
  async issueForDeploy(userId: string, agentTypeId: string, keys: string[]): Promise<IssuedSecretRequest> {
    if (keys.length === 0) throw new BadRequestException('Name the env vars to override');
    const wanted = this.checkKeys(keys);
    const agentType = await this.prisma.agentType.findUnique({
      where: { id: agentTypeId },
      select: AGENT_TYPE_MANIFEST_SELECT,
    });
    if (!agentType) throw new NotFoundException(`Agent type ${agentTypeId} not found`);
    const declared = new Set(extractEnvVarSettings(declaredEnv(agentType)).map((s) => s.name));
    const undeclared = wanted.filter((k) => !declared.has(k));
    if (undeclared.length > 0) {
      throw new BadRequestException(
        `${undeclared.join(', ')} ${undeclared.length === 1 ? 'is not an env var' : 'are not env vars'} this ` +
          'agent type declares (see agent_types_get: requirements.env)',
      );
    }
    return this.issue(userId, 'DEPLOY_OVERRIDE', { agentTypeId }, wanted);
  }

  private checkKeys(keys: string[]): string[] {
    const bad = keys.filter((k) => !ENV_KEY_RE.test(k));
    if (bad.length > 0) {
      throw new BadRequestException(`Not env var names: ${bad.map((k) => JSON.stringify(k.slice(0, 64))).join(', ')}`);
    }
    return [...new Set(keys)];
  }

  private async issue(
    userId: string,
    kind: SecretRequestKind,
    target: { envVarTemplateId?: string; connectorId?: string; agentTypeId?: string },
    keys: string[],
  ): Promise<IssuedSecretRequest> {
    const { token, tokenHash } = newSecretRequestToken();
    const now = new Date();
    const row = await this.prisma.$transaction(async (tx) => {
      // A newer link replaces any open one for the same template or connector,
      // so only one link can fill it. Deploy overrides each stand alone.
      if (kind !== 'DEPLOY_OVERRIDE') {
        await tx.secretRequest.updateMany({
          where: { userId, kind, ...target, filledAt: null, cancelledAt: null, expiresAt: { gt: now } },
          data: { cancelledAt: now },
        });
      }
      return tx.secretRequest.create({
        data: {
          userId,
          kind,
          ...target,
          keys,
          tokenHash,
          expiresAt: new Date(now.getTime() + SECRET_REQUEST_TTL_MS),
        },
      });
    });
    this.logger.log(`Secret request ${row.id} (${kind}, keys ${keys.join(', ')}) issued for user ${userId}`);
    return { ...this.summarize(row), token };
  }

  // ---------------------------------------------------------------- read

  async get(secretRequestId: string, userId: string): Promise<SecretRequestSummary> {
    const row = await this.prisma.secretRequest.findUnique({ where: { id: secretRequestId } });
    if (!row || row.userId !== userId) throw new NotFoundException(`Secret request ${secretRequestId} not found`);
    return this.summarize(row);
  }

  /** The open link for a template, if any, for env_var_templates_get. */
  async pendingForTemplate(envVarTemplateId: string): Promise<SecretRequestSummary | null> {
    const row = await this.prisma.secretRequest.findFirst({
      where: { envVarTemplateId, filledAt: null, cancelledAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    return row ? this.summarize(row) : null;
  }

  /**
   * The keys among `keys` that are secrets for this agent type, and so may
   * not travel in an MCP call: declared secrets, untyped settings and custom
   * variables (the rule is `secretKeys` in env-var-settings.ts).
   */
  async secretKeysFor(agentTypeId: string, keys: string[]): Promise<string[]> {
    if (keys.length === 0) return [];
    const agentType = await this.prisma.agentType.findUnique({
      where: { id: agentTypeId },
      select: AGENT_TYPE_MANIFEST_SELECT,
    });
    // Without its type nothing is declared, and every key would read as a secret.
    if (!agentType) throw new NotFoundException(`Agent type ${agentTypeId} not found`);
    return secretKeys(declaredEnv(agentType), keys);
  }

  /**
   * The required env vars of the template's agent type that the template does
   * not hold. Optional secrets (alternative provider keys and the like) are
   * left to an explicit `keys`, so a first link asks only for what a deploy needs.
   */
  async missingTemplateSecrets(envVarTemplateId: string, userId: string): Promise<string[]> {
    const template = await this.envVarTemplates.findOne(envVarTemplateId, userId);
    const agentType = await this.prisma.agentType.findUnique({
      where: { id: template.agentTypeId },
      select: AGENT_TYPE_MANIFEST_SELECT,
    });
    // Stored secrets come back as names only; any value stands in for them.
    const stored = Object.fromEntries(template.variableKeys.map((k) => [k, 'stored']));
    const missing = missingEnvVars(declaredEnv(agentType), { ...stored, ...template.settings });
    // A link asks for secrets; the other settings can be given in the call.
    return this.secretKeysFor(template.agentTypeId, missing);
  }

  /** The link's page, for its owner. Marks it opened. */
  async pageForOwner(token: string, userId: string): Promise<SecretRequestPage> {
    const row = await this.ownedByToken(token, userId);
    if (!row.openedAt) {
      await this.prisma.secretRequest.update({ where: { id: row.id }, data: { openedAt: new Date() } });
    }
    return {
      kind: KIND_OUT[row.kind],
      targetName: await this.targetName(row),
      keys: await this.pageKeys(row),
      state: secretRequestState(row),
      expiresAt: row.expiresAt,
    };
  }

  /** What a file would set, without setting anything. */
  async preview(token: string, userId: string, input: FillInput): Promise<FillReport> {
    const row = await this.ownedByToken(token, userId);
    return this.plan(row, input).report;
  }

  // ---------------------------------------------------------------- fill

  /**
   * Fill a link once. The browser needs the owner logged in; an upload has
   * only the link. A fill that cannot be written (no usable value, or a value
   * the agent type refuses) leaves the link open.
   */
  async fill(token: string, input: FillInput, origin: FillOrigin): Promise<FillReport> {
    const row = await this.byToken(token);
    if (!row || (origin.userId !== undefined && row.userId !== origin.userId)) {
      throw new NotFoundException('This link does not exist');
    }
    const { report, values } = this.plan(row, input);
    if (Object.keys(values).length === 0) {
      throw new BadRequestException([...report.problems].join('; ') || 'Nothing to set');
    }

    // Claim the link first, so two fills at once cannot both write.
    const now = new Date();
    const claimed = await this.prisma.secretRequest.updateMany({
      where: { id: row.id, filledAt: null, cancelledAt: null, expiresAt: { gt: now } },
      data: {
        filledAt: now,
        filledVia: origin.via,
        filledIp: origin.ip?.slice(0, 100),
        filledUserAgent: origin.userAgent?.slice(0, 300),
        keysSet: Object.keys(values),
      },
    });
    if (claimed.count === 0) {
      throw new GoneException('This link has been used, replaced or has expired. Ask for a new one.');
    }

    try {
      await this.write(row, values);
    } catch (error) {
      // Not written: open the link again, so the owner can correct and retry.
      await this.prisma.secretRequest.update({
        where: { id: row.id },
        data: { filledAt: null, filledVia: null, filledIp: null, filledUserAgent: null, keysSet: [] },
      });
      throw error;
    }

    this.logger.log(
      `Secret request ${row.id} filled via ${origin.via}: ${Object.keys(values).join(', ')}`,
    );
    await this.userMessages.createSecretsSetMessage(row.userId, {
      secretRequestId: row.id,
      targetName: await this.targetName(row),
      keys: Object.keys(values),
      via: origin.via,
      ...(row.kind === 'DEPLOY_OVERRIDE' ? { deployOverride: true } : {}),
    });
    return report;
  }

  private plan(row: SecretRequest, input: FillInput): { report: FillReport; values: Record<string, string> } {
    const problems: string[] = [];
    let given: Record<string, string> = {};
    if (input.envFile !== undefined) {
      const parsed = parseDotenv(input.envFile);
      problems.push(...parsed.problems);
      given = parsed.values;
    }
    // Typed values win over the same key in a file. Their names are checked
    // the way a file's are.
    for (const [key, value] of Object.entries(input.values ?? {})) {
      if (ENV_KEY_RE.test(key)) given[key] = value;
      else problems.push(`"${key.slice(0, 64)}" is not a variable name`);
    }
    const plan = planFill(row.kind, row.keys, given, input.key);
    if (plan.problem) problems.push(plan.problem);
    return {
      values: plan.problem ? {} : plan.values,
      report: {
        keysSet: plan.problem ? [] : Object.keys(plan.values),
        ignored: plan.ignored,
        extra: plan.problem ? [] : plan.extra,
        missing: plan.missing,
        problems,
      },
    };
  }

  private async write(row: SecretRequest, values: Record<string, string>): Promise<void> {
    switch (row.kind) {
      case 'TEMPLATE_KEYS':
        // The template's own update checks each declared value's type.
        await this.envVarTemplates.update(row.envVarTemplateId!, row.userId, { variables: values });
        return;
      case 'CONNECTOR_TOKEN':
        await this.connectors.update(row.connectorId!, row.userId, { token: values[CONNECTOR_TOKEN_KEY] });
        return;
      case 'DEPLOY_OVERRIDE':
        await this.prisma.secretRequest.update({
          where: { id: row.id },
          data: { valuesEncrypted: this.encryption.encrypt(values) },
        });
        return;
    }
  }

  // ---------------------------------------------------------------- deploy

  /**
   * Take a filled deploy override for one deploy of `agentTypeId`. The caller
   * deploys with the values, then calls `finishDeployOverride`, or
   * `releaseDeployOverride` if the deploy failed.
   */
  async claimDeployOverride(
    secretRequestId: string,
    userId: string,
    agentTypeId: string,
  ): Promise<Record<string, string>> {
    const row = await this.prisma.secretRequest.findUnique({ where: { id: secretRequestId } });
    if (!row || row.userId !== userId || row.kind !== 'DEPLOY_OVERRIDE') {
      throw new NotFoundException(`Deploy override ${secretRequestId} not found`);
    }
    if (row.agentTypeId !== agentTypeId) {
      throw new BadRequestException(
        `Deploy override ${secretRequestId} was asked for agent type ${row.agentTypeId}, not ${agentTypeId}`,
      );
    }
    const state = secretRequestState(row);
    if (state === 'expired' && row.valuesEncrypted) {
      await this.prisma.secretRequest.update({ where: { id: row.id }, data: { valuesEncrypted: null } });
    }
    if (state !== 'filled' || !row.valuesEncrypted) {
      throw new BadRequestException(
        state === 'used'
          ? `Deploy override ${secretRequestId} was already used by a deploy; ask for a new one`
          : `Deploy override ${secretRequestId} has not been filled in (${state})`,
      );
    }
    const claimed = await this.prisma.secretRequest.updateMany({
      where: { id: row.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (claimed.count === 0) {
      throw new BadRequestException(`Deploy override ${secretRequestId} was already used by a deploy`);
    }
    return this.encryption.decrypt(row.valuesEncrypted);
  }

  /** The deploy took the values: drop them here (the agent keeps its own copy). */
  async finishDeployOverride(secretRequestId: string, agentId: string): Promise<void> {
    await this.prisma.secretRequest.update({
      where: { id: secretRequestId },
      data: { valuesEncrypted: null, consumedByAgentId: agentId },
    });
  }

  async releaseDeployOverride(secretRequestId: string): Promise<void> {
    await this.prisma.secretRequest.update({
      where: { id: secretRequestId },
      data: { consumedAt: null },
    });
  }

  /**
   * Drop the values of deploy overrides filled more than FILLED_OVERRIDE_TTL_MS
   * ago: never deployed, or claimed by a deploy that never finished.
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async dropStaleOverrides(now = new Date()): Promise<number> {
    const { count } = await this.prisma.secretRequest.updateMany({
      where: {
        kind: 'DEPLOY_OVERRIDE',
        valuesEncrypted: { not: null },
        filledAt: { lt: new Date(now.getTime() - FILLED_OVERRIDE_TTL_MS) },
      },
      data: { valuesEncrypted: null },
    });
    if (count > 0) this.logger.log(`Dropped the values of ${count} unused deploy override(s)`);
    return count;
  }

  // ---------------------------------------------------------------- helpers

  private byToken(token: string): Promise<SecretRequest | null> {
    if (!token || token.length > 128) return Promise.resolve(null);
    return this.prisma.secretRequest.findUnique({ where: { tokenHash: hashSecretRequestToken(token) } });
  }

  private async ownedByToken(token: string, userId: string): Promise<SecretRequest> {
    const row = await this.byToken(token);
    // Someone else's link reads as missing, the same as a wrong one.
    if (!row || row.userId !== userId) throw new NotFoundException('This link does not exist');
    return row;
  }

  private async targetName(row: SecretRequest): Promise<string> {
    if (row.envVarTemplateId) {
      const t = await this.prisma.envVarTemplate.findUnique({ where: { id: row.envVarTemplateId }, select: { name: true } });
      return t?.name ?? 'env var template';
    }
    if (row.connectorId) {
      const c = await this.prisma.connector.findUnique({ where: { id: row.connectorId }, select: { name: true } });
      return c?.name ?? 'connector';
    }
    const a = row.agentTypeId
      ? await this.prisma.agentType.findUnique({ where: { id: row.agentTypeId }, select: { name: true } })
      : null;
    return `a deploy of ${a?.name ?? 'an agent'}`;
  }

  /** The fields the page shows, with the declared label and description where there is one. */
  private async pageKeys(row: SecretRequest): Promise<SecretRequestPage['keys']> {
    if (row.kind === 'CONNECTOR_TOKEN') {
      return [{ name: CONNECTOR_TOKEN_KEY, label: 'Token', required: true, isSet: false }];
    }
    const agentTypeId =
      row.agentTypeId ??
      (await this.prisma.envVarTemplate.findUnique({
        where: { id: row.envVarTemplateId! },
        select: { agentTypeId: true },
      }))?.agentTypeId;
    const agentType = agentTypeId
      ? await this.prisma.agentType.findUnique({ where: { id: agentTypeId }, select: AGENT_TYPE_MANIFEST_SELECT })
      : null;
    const settings = new Map(extractEnvVarSettings(declaredEnv(agentType)).map((s) => [s.name, s]));
    const held = new Set(
      row.envVarTemplateId ? (await this.envVarTemplates.findOne(row.envVarTemplateId, row.userId)).variableKeys : [],
    );
    return row.keys.map((name) => {
      const s = settings.get(name);
      return { name, label: s?.label, description: s?.description, required: !!s?.required, isSet: held.has(name) };
    });
  }

  private summarize(row: SecretRequest): SecretRequestSummary {
    return {
      secretRequestId: row.id,
      kind: KIND_OUT[row.kind],
      ...(row.envVarTemplateId ? { envVarTemplateId: row.envVarTemplateId } : {}),
      ...(row.connectorId ? { connectorId: row.connectorId } : {}),
      ...(row.agentTypeId ? { agentTypeId: row.agentTypeId } : {}),
      keys: row.keys,
      state: secretRequestState(row),
      expiresAt: row.expiresAt,
      ...(row.filledAt ? { filledAt: row.filledAt, filledVia: row.filledVia ?? undefined } : {}),
      keysSet: row.keysSet,
    };
  }
}
