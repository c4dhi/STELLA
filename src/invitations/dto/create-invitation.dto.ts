import { IsString, IsOptional, IsBoolean, IsNumber, Min, Max } from 'class-validator';

export class CreateInvitationDto {
  @IsOptional()
  @IsString()
  participantName?: string;

  @IsOptional()
  @IsString()
  customMessage?: string;

  @IsOptional()
  @IsString()
  visualizerType?: string;

  @IsOptional()
  @IsBoolean()
  visualizerLocked?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(8760) // Max 1 year in hours
  expiresInHours?: number;

  // Max session duration in seconds, measured from first agent message.
  // null/undefined = no limit (default). Max 7200 (2h).
  @IsOptional()
  @IsNumber()
  @Min(60)
  @Max(7200)
  maxSessionDurationSeconds?: number;

  /**
   * A survey template the participant goes through around the session (#1185).
   * The invitation gets a fixed copy of the template's current version, so
   * later template edits never reach a participant already invited.
   */
  @IsOptional()
  @IsString()
  surveyTemplateId?: string;
}
