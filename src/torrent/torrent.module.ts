import { Module } from '@nestjs/common';
import { TorrentService } from './torrent.service';
import { MediaService } from './media.service';
import { PlayController } from './play.controller';

@Module({
  controllers: [PlayController],
  providers: [TorrentService, MediaService],
  exports: [TorrentService, MediaService],
})
export class TorrentModule {}
