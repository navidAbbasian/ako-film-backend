import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'crypto';
import { AdsService } from './ads.service';
import { CreateAdDto, UpdateAdDto, UpdateAdSettingsDto } from './ads.dto';
import { adsUploadOptions } from './ads-upload';

/** Simple shared-secret guard: header X-Admin-Token must equal ADMIN_TOKEN. */
function adminTokenOk(expected: string, got: string | undefined): boolean {
  if (!expected || !got) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

// A guard class so it can be applied with @UseGuards
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx
      .switchToHttp()
      .getRequest<{ headers: Record<string, string | undefined> }>();
    const expected = this.config.get<string>('ADMIN_TOKEN') ?? '';
    const got = req.headers['x-admin-token'];
    if (!adminTokenOk(expected, got))
      throw new ForbiddenException('Admin token required');
    return true;
  }
}

/**
 * Ad management (no admin UI yet): manage campaigns with curl.
 *   curl -H "X-Admin-Token: $ADMIN_TOKEN" https://site/api/admin/ads
 */
@Controller('admin/ads')
@UseGuards(AdminGuard)
export class AdsAdminController {
  constructor(private readonly ads: AdsService) {}

  @Get()
  list() {
    return this.ads.listAll();
  }

  /** Upload an ad video or banner image (multipart field "file") → { url }. */
  @Post('upload')
  @UseInterceptors(FileInterceptor('file', adsUploadOptions()))
  upload(@UploadedFile() file: Express.Multer.File | undefined) {
    if (!file) throw new BadRequestException('No file received (field "file")');
    return {
      url: `/api/ads/media/${file.filename}`,
      size: file.size,
      name: file.originalname,
    };
  }

  @Get('settings')
  settings() {
    return this.ads.settings();
  }

  @Patch('settings')
  updateSettings(@Body() dto: UpdateAdSettingsDto) {
    return this.ads.updateSettings(dto);
  }

  @Post()
  create(@Body() dto: CreateAdDto) {
    return this.ads.create(dto);
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAdDto) {
    return this.ads.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.ads.remove(id);
  }
}
