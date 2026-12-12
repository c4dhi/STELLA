import { IsIn } from 'class-validator';
import {
  ACCESS_LEVELS,
  type AccessLevel,
} from '../../access-tokens/access-token.util.js';

export class ApproveRequestDto {
  @IsIn(ACCESS_LEVELS)
  access: AccessLevel;
}
