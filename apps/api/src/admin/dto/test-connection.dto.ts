import { Type } from 'class-transformer';
import { IsDefined, IsEmail, IsNotEmpty, IsObject, IsOptional, IsString, ValidateNested } from 'class-validator';

/** A mailbox credential used for ONE authenticate call and then discarded. */
export class ProbeDto {
  @IsEmail()
  email: string;

  @IsString()
  @IsNotEmpty()
  password: string;
}

export class TestConnectionDto {
  @IsString()
  @IsNotEmpty()
  provider: string;

  @IsObject()
  config: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  secrets?: Record<string, string>;

  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => ProbeDto)
  probe: ProbeDto;
}
