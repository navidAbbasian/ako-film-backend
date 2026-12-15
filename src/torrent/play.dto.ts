import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class ResolveDto {
  @IsString()
  magnet: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  fileIdx?: number;

  /** For series season packs: pick the file matching SxxEyy. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(500)
  season?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(5000)
  episode?: number;
}
