import {
  IsIn,
  Matches,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class ProgressDto {
  @IsIn(['movie', 'tv'])
  mediaType: 'movie' | 'tv';

  @IsInt()
  @Min(1)
  tmdbId: number;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  imdbId?: string;

  @IsString()
  @MaxLength(300)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  posterUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  backdropUrl?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  season?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  episode?: number;

  @IsNumber()
  @Min(0)
  position: number;

  @IsNumber()
  @Min(0)
  duration: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  infoHash?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  releaseName?: string;
}

export class WatchlistDto {
  @IsIn(['movie', 'tv'])
  mediaType: 'movie' | 'tv';

  @IsInt()
  @Min(1)
  tmdbId: number;

  @IsString()
  @MaxLength(300)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  posterUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  releaseDate?: string;

  @IsOptional()
  @IsNumber()
  voteAverage?: number;
}

export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  displayName?: string;

  /** "preset:<1-24>", a data:image/(png|jpeg|webp);base64 URL (≤ 200 KB), or "" to remove. */
  @IsOptional()
  @IsString()
  @MaxLength(280_000)
  @Matches(
    /^(|preset:\d{1,2}|data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+)$/,
  )
  avatar?: string;
}

export class ChangePasswordDto {
  @IsString()
  @MinLength(6)
  @MaxLength(100)
  currentPassword: string;

  @IsString()
  @MinLength(8)
  @MaxLength(100)
  newPassword: string;
}
