import { Module } from '@nestjs/common';
import { TorrentService } from './torrent.service';
import { PlayController } from './play.controller';

@Module({
  controllers: [PlayController],
  providers: [TorrentService],
  exports: [TorrentService],
})
export class TorrentModule {}
