import {
  BadRequestException,
  Body,
  Patch,
  Post,
  HttpCode,
  UnauthorizedException,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Put,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { PublicUser } from '../users/user.entity';
import { LibraryService } from './library.service';
import {
  ChangePasswordDto,
  ProgressDto,
  UpdateProfileDto,
  WatchlistDto,
} from './library.dto';
import * as bcrypt from 'bcryptjs';
import { UsersService } from '../users/users.service';
import { toPublicUser } from '../users/user.entity';

function mediaType(v: string): 'movie' | 'tv' {
  if (v !== 'movie' && v !== 'tv')
    throw new BadRequestException('bad mediaType');
  return v;
}

/** The signed-in user's library: continue watching + watchlist. */
@Controller('me')
@UseGuards(JwtAuthGuard)
export class LibraryController {
  constructor(
    private readonly library: LibraryService,
    private readonly users: UsersService,
  ) {}

  // ---- profile ----

  @Patch()
  async updateProfile(
    @CurrentUser() user: PublicUser,
    @Body() dto: UpdateProfileDto,
  ) {
    const data: { displayName?: string; avatar?: string | null } = {};
    if (dto.displayName !== undefined)
      data.displayName = dto.displayName.trim();
    if (dto.avatar !== undefined)
      data.avatar = dto.avatar === '' ? null : dto.avatar;
    const updated = await this.users.update(user.id, data);
    return toPublicUser(updated!);
  }

  @Post('password')
  @HttpCode(200)
  async changePassword(
    @CurrentUser() user: PublicUser,
    @Body() dto: ChangePasswordDto,
  ) {
    const full = await this.users.findByIdWithHash(user.id);
    if (
      !full ||
      !(await bcrypt.compare(dto.currentPassword, full.passwordHash))
    ) {
      throw new UnauthorizedException('WRONG_PASSWORD');
    }
    await this.users.update(user.id, {
      passwordHash: await bcrypt.hash(dto.newPassword, 10),
    });
    return { ok: true };
  }

  @Get('stats')
  stats(@CurrentUser() user: PublicUser) {
    return this.library.stats(user.id);
  }

  @Get('history')
  history(@CurrentUser() user: PublicUser) {
    return this.library.history(user.id);
  }

  // ---- likes ----

  @Get('likes')
  likes(@CurrentUser() user: PublicUser) {
    return this.library.listLikes(user.id);
  }

  @Put('likes')
  like(@CurrentUser() user: PublicUser, @Body() dto: WatchlistDto) {
    return this.library.addLike(user.id, dto);
  }

  @Delete('likes/:mediaType/:tmdbId')
  unlike(
    @CurrentUser() user: PublicUser,
    @Param('mediaType') mt: string,
    @Param('tmdbId', ParseIntPipe) tmdbId: number,
  ) {
    return this.library.removeLike(user.id, mediaType(mt), tmdbId);
  }

  @Get('progress')
  continueWatching(@CurrentUser() user: PublicUser) {
    return this.library.continueWatching(user.id);
  }

  @Get('progress/:mediaType/:tmdbId')
  async one(
    @CurrentUser() user: PublicUser,
    @Param('mediaType') mt: string,
    @Param('tmdbId', ParseIntPipe) tmdbId: number,
  ) {
    return (
      (await this.library.getProgress(user.id, mediaType(mt), tmdbId)) ?? {}
    );
  }

  @Put('progress')
  save(@CurrentUser() user: PublicUser, @Body() dto: ProgressDto) {
    return this.library.saveProgress(user.id, dto);
  }

  @Delete('progress/:mediaType/:tmdbId')
  removeProgress(
    @CurrentUser() user: PublicUser,
    @Param('mediaType') mt: string,
    @Param('tmdbId', ParseIntPipe) tmdbId: number,
  ) {
    return this.library.removeProgress(user.id, mediaType(mt), tmdbId);
  }

  @Get('watchlist')
  watchlist(@CurrentUser() user: PublicUser) {
    return this.library.listWatchlist(user.id);
  }

  @Put('watchlist')
  add(@CurrentUser() user: PublicUser, @Body() dto: WatchlistDto) {
    return this.library.addWatchlist(user.id, dto);
  }

  @Delete('watchlist/:mediaType/:tmdbId')
  remove(
    @CurrentUser() user: PublicUser,
    @Param('mediaType') mt: string,
    @Param('tmdbId', ParseIntPipe) tmdbId: number,
  ) {
    return this.library.removeWatchlist(user.id, mediaType(mt), tmdbId);
  }
}
