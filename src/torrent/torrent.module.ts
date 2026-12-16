import { Module } from '@nestjs/common';
import { TorrentService } from './torrent.service';
import { MediaService } from './media.service';
import { HlsService } from './hls.service';
import { PlayController } from './play.controller';

@Module({
  controllers: [PlayController],
  providers: [TorrentService, MediaService, HlsService],
  exports: [TorrentService, MediaService, HlsService],
})
export class TorrentModule {}
