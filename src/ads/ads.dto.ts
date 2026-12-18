import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateAdDto {
  @IsIn(['preroll', 'banner'])
  kind: 'preroll' | 'banner';

  @IsString()
  @MaxLength(120)
  title: string;

  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @MaxLength(500)
  videoUrl?: string;

  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @MaxLength(500)
  imageUrl?: string;

  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @MaxLength(500)
  linkUrl?: string;

  /** Banner only: square (bottom-left) or rectangle (bottom bar). */
  @IsOptional()
  @IsIn(['square', 'rectangle'])
  placement?: 'square' | 'rectangle';

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(120)
  skipAfterSeconds?: number;

  @IsOptional()
  @IsInt()
  @Min(-1000)
  @Max(1000)
  priority?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsISO8601()
  startsAt?: string | null;

  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;
}

export class UpdateAdDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @MaxLength(500)
  videoUrl?: string | null;

  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @MaxLength(500)
  imageUrl?: string | null;

  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @MaxLength(500)
  linkUrl?: string | null;

  @IsOptional()
  @IsIn(['square', 'rectangle'])
  placement?: 'square' | 'rectangle';

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(120)
  skipAfterSeconds?: number;

  @IsOptional()
  @IsInt()
  @Min(-1000)
  @Max(1000)
  priority?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsISO8601()
  startsAt?: string | null;

  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;
}

export class UpdateAdSettingsDto {
  @IsOptional()
  @IsBoolean()
  prerollEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  bannersEnabled?: boolean;

  /** 0 = show banners right from the start; 20 = every 20 minutes of the film. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(240)
  bannerIntervalMinutes?: number;

  /** Auto-hide banners after N seconds (0 = keep until closed). */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(600)
  bannerDurationSeconds?: number;
}
