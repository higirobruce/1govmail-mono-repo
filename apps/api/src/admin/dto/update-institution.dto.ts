import { Transform } from 'class-transformer';
import { IsBoolean, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { normalizeDomain } from './create-institution.dto';

/**
 * `id` and `provider` are immutable after create, so they are not declared
 * here at all: the global ValidationPipe (whitelist) strips a stray value
 * rather than silently applying it, and the service refuses it if called
 * directly.
 */
export class UpdateInstitutionDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  label?: string;

  @IsOptional()
  @Transform(normalizeDomain)
  @IsString()
  emailDomain?: string | null;

  /** Merged over the stored config. */
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  /**
   * Per secret key: a string sets it, an explicit null clears it, an omitted
   * key (or an empty string, which is what a blank password input sends)
   * keeps what is stored.
   */
  @IsOptional()
  @IsObject()
  secrets?: Record<string, string | null>;

  @IsOptional()
  @IsObject()
  capabilityOverrides?: Record<string, boolean>;

  @IsOptional()
  @IsInt()
  @Min(0)
  position?: number;

  @IsOptional()
  @IsBoolean()
  testPassed?: boolean;

  @IsOptional()
  @IsBoolean()
  saveWithoutTesting?: boolean;
}
