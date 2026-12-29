import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators';
import { UuidPipe } from '../../common/pagination';
import { AvatarService } from './avatar.service';

@ApiTags('Profile')
@Controller('avatars')
export class AvatarsController {
  constructor(private readonly avatars: AvatarService) {}

  /** Authenticated by the expiring signature. */
  @Public() @Get(':id')
  @Header('Cross-Origin-Resource-Policy', 'cross-origin')
  download(@Param('id', UuidPipe) id: string, @Query('exp') exp: string, @Query('sig') sig: string) {
    return this.avatars.download(id, exp, sig);
  }
}
