import {
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  IsISO8601,
} from 'class-validator';

export class CreateSurveyTemplateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name: string;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  description?: string;

  /** Omit for an empty survey with neutral defaults. */
  @IsObject()
  @IsOptional()
  content?: Record<string, unknown>;
}

export class UpdateSurveyTemplateDto {
  /** The version this edit was based on. A stale one is refused with 409. */
  @IsInt()
  @Min(1)
  baseVersion: number;

  @IsString()
  @IsOptional()
  @IsNotEmpty()
  @MaxLength(255)
  name?: string;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  description?: string;

  @IsObject()
  @IsOptional()
  content?: Record<string, unknown>;
}

export class ShareSurveyTemplateDto {
  @IsEmail()
  email: string;

  @IsIn(['EDIT', 'USE'])
  role: 'EDIT' | 'USE';
}

export class UpdateShareDto {
  @IsIn(['EDIT', 'USE'])
  role: 'EDIT' | 'USE';
}

export class UseTemplateInProjectDto {
  @IsString()
  @IsNotEmpty()
  templateId: string;
}

export class UpdateProjectSurveyDto {
  @IsInt()
  @Min(1)
  baseVersion: number;

  @IsObject()
  content: Record<string, unknown>;
}

export class PullTemplateVersionDto {
  @IsInt()
  @Min(1)
  baseVersion: number;
}

export class SaveCopyAsTemplateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name: string;
}

export class SubmitSurveyPageDto {
  /** Answers keyed by component id (matrix rows by componentId.rowId). */
  @IsObject()
  answers: Record<string, unknown>;

  /** True on the second Continue after a reminder. */
  @IsOptional()
  @IsIn([true, false])
  acknowledged?: boolean;
}

export class EndSurveySessionDto {
  @IsIn(['completed', 'time_limit', 'connection_lost', 'agent_error', 'left'])
  ending: 'completed' | 'time_limit' | 'connection_lost' | 'agent_error' | 'left';
}

/** Starting a survey run: the query of the link the participant opened (#1187). */
export class StartSurveyRunDto {
  /** URL parameters as given; only the names the survey keeps are stored. */
  @IsObject()
  @IsOptional()
  query?: Record<string, unknown>;
}

/** Which survey's results, and which participants by when they started (#1188). */
export class SurveyResultsQueryDto {
  @IsString()
  @IsOptional()
  surveyId?: string;

  @IsISO8601()
  @IsOptional()
  from?: string;

  @IsISO8601()
  @IsOptional()
  to?: string;
}
