import { Controller, Get, Param, ParseIntPipe } from '@nestjs/common';
import { StreamsService } from './streams.service';

@Controller('streams')
export class StreamsController {
  constructor(private readonly streams: StreamsService) {}

  @Get('movie/:imdbId')
  movie(@Param('imdbId') imdbId: string) {
    return this.streams.getStreams('movie', imdbId);
  }

  @Get('series/:imdbId/:season/:episode')
  series(
    @Param('imdbId') imdbId: string,
    @Param('season', ParseIntPipe) season: number,
    @Param('episode', ParseIntPipe) episode: number,
  ) {
    return this.streams.getStreams('tv', imdbId, season, episode);
  }
}
