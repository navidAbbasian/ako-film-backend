import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { RedisModule } from './redis/redis.module';
import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { TmdbModule } from './tmdb/tmdb.module';
import { StreamsModule } from './streams/streams.module';
import { TorrentModule } from './torrent/torrent.module';
import { SubtitlesModule } from './subtitles/subtitles.module';
import { LibraryModule } from './library/library.module';
import { DirectModule } from './direct/direct.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get<string>('DB_HOST', 'localhost'),
        port: config.get<number>('DB_PORT', 5432),
        username: config.get<string>('DB_USER', 'ako'),
        password: config.get<string>('DB_PASSWORD', 'ako_dev_password'),
        database: config.get<string>('DB_NAME', 'ako_film'),
        autoLoadEntities: true,
        // Dev only: auto-create tables. Replace with migrations before production.
        synchronize: config.get<string>('NODE_ENV') !== 'production',
      }),
    }),
    RedisModule,
    UsersModule,
    AuthModule,
    TmdbModule,
    StreamsModule,
    TorrentModule,
    SubtitlesModule,
    LibraryModule,
    DirectModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
