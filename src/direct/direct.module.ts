import { Module } from '@nestjs/common';
import { CcloudService } from './ccloud.service';
import { DirectController } from './direct.controller';
import { TorrentModule } from '../torrent/torrent.module';

@Module({
  imports: [TorrentModule],
  controllers: [DirectController],
  providers: [CcloudService],
})
export class DirectModule {}
