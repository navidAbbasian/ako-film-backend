import { Module } from '@nestjs/common';
import { TorrentService } from './torrent.service';
import { MediaService } from './media.service';
import { HlsService } from './hls.service';
import { PlayController } from './play.controller';
import { EdgeController } from './edge.controller';

@Module({
  controllers: [PlayController, EdgeController],
  providers: [TorrentService, MediaService, HlsService],
  exports: [TorrentService, MediaService, HlsService],
})
export class TorrentModule {}
