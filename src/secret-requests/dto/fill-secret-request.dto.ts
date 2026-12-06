import { IsObject, IsOptional, IsString, MaxLength, Matches } from 'class-validator';
import { MAX_ENV_FILE_BYTES } from '../secret-request.util.js';

/** A fill or preview from the link's page: typed values, a .env file, or both. */
export class FillSecretRequestDto {
  @IsOptional()
  @IsObject()
  values?: Record<string, string>;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_ENV_FILE_BYTES)
  envFile?: string;

  /** For a connector link: which key of the file is the token. */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/)
  key?: string;
}
