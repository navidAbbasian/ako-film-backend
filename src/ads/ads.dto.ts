import {
  IsBoolean,
  Matches,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Ad media URLs: an absolute http(s) URL or a file uploaded from the admin
 * panel (POST /api/admin/ads/upload → /api/ads/media/<name>).
 */
export const AD_MEDIA_URL =
  /^(https?:\/\/[^\s]+|\/api\/ads\/media\/[A-Za-z0-9._-]+)$/;

export class CreateAdDto {
  @IsIn(['preroll', 'banner'])
  kind: 'preroll' | 'banner';

  @IsString()
  @MaxLength(120)
  title: string;

  @IsOptional()
  @Matches(AD_MEDIA_URL)
  @MaxLength(500)
  videoUrl?: string;

  @IsOptional()
  @Matches(AD_MEDIA_URL)
  @MaxLength(500)
  imageUrl?: string;

  @IsOptional()
  @Matches(AD_MEDIA_URL)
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
  @Matches(AD_MEDIA_URL)
  @MaxLength(500)
  videoUrl?: string | null;

  @IsOptional()
  @Matches(AD_MEDIA_URL)
  @MaxLength(500)
  imageUrl?: string | null;

  @IsOptional()
  @Matches(AD_MEDIA_URL)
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

  @IsOptional()
  @IsBoolean()
  squareBannersEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  rectangleBannersEnabled?: boolean;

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
