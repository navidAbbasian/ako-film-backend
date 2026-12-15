import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LikedItem, WatchProgress, WatchlistItem } from './library.entities';
import { UsersModule } from '../users/users.module';
import { LibraryService } from './library.service';
import { LibraryController } from './library.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([WatchProgress, WatchlistItem, LikedItem]),
    UsersModule,
  ],
  controllers: [LibraryController],
  providers: [LibraryService],
})
export class LibraryModule {}
