import { IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class UpdateTodayPrefsDto {
  @IsOptional()
  @IsIn(['tab', 'modal'])
  mode?: 'tab' | 'modal';

  /** true stamps todayIntroSeenAt; it can never be un-set. */
  @IsOptional()
  @IsBoolean()
  introSeen?: boolean;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  lastShownDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  tz?: string;
}
