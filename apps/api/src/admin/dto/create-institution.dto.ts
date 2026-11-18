import { Transform } from 'class-transformer';
import {
  IsBoolean, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, Matches, MaxLength, Min,
} from 'class-validator';

export const INSTITUTION_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}$/;

/** Trim + lowercase; blank means "no domain". The service normalizes again for direct callers. */
export const normalizeDomain = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() || null : value;

export class CreateInstitutionDto {
  @Matches(INSTITUTION_ID_PATTERN, {
    message: 'id must be 2-39 characters: lowercase letters, digits and hyphens, starting with a letter or digit',
  })
  id: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  label: string;

  @IsString()
  @IsNotEmpty()
  provider: string;

  @IsOptional()
  @Transform(normalizeDomain)
  @IsString()
  emailDomain?: string | null;

  @IsObject()
  config: Record<string, unknown>;

  /** Secret-field values, by key. Write-only: never echoed back. */
  @IsOptional()
  @IsObject()
  secrets?: Record<string, string>;

  @IsOptional()
  @IsObject()
  capabilityOverrides?: Record<string, boolean>;

  @IsOptional()
  @IsInt()
  @Min(0)
  position?: number;

  /** Whether the form's connection test passed. Creating requires true. */
  @IsBoolean()
  testPassed: boolean;
}
