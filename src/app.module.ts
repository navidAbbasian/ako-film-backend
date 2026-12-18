import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { dataSourceOptions } from './database/data-source';
import { RedisModule } from './redis/redis.module';
import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { TmdbModule } from './tmdb/tmdb.module';
import { StreamsModule } from './streams/streams.module';
import { TorrentModule } from './torrent/torrent.module';
import { SubtitlesModule } from './subtitles/subtitles.module';
import { LibraryModule } from './library/library.module';
import { DirectModule } from './direct/direct.module';
import { LoggerModule } from 'nestjs-pino';
import { MonitoringModule } from './monitoring/monitoring.module';
import { ClientErrorsModule } from './monitoring/client-errors.module';
import { loggerParams } from './monitoring/logging';
import { AdsModule } from './ads/ads.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    LoggerModule.forRoot(loggerParams()),
    MonitoringModule,
    ClientErrorsModule,
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        ...dataSourceOptions({
          DB_HOST: config.get<string>('DB_HOST'),
          DB_PORT: config.get<string>('DB_PORT'),
          DB_USER: config.get<string>('DB_USER'),
          DB_PASSWORD: config.get<string>('DB_PASSWORD'),
          DB_NAME: config.get<string>('DB_NAME'),
        }),
        // Pending migrations are applied at boot (idempotent, in a transaction).
        migrationsRun:
          config.get<string>('DB_MIGRATIONS_RUN', 'true') !== 'false',
        migrationsTransactionMode: 'each',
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
    AdsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
