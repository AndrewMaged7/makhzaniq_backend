import 'multer';
import { Body, Controller, Get, Header, Param, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Meta, RequestMeta, Tenant, TenantContext } from '../../common/context';
import { Can, Public, RateLimit } from '../../common/decorators';
import { UuidPipe } from '../../common/pagination';
import { FileTargetDto } from './files.dto';
import { FilesService } from './files.service';

@ApiTags('Files')
@Controller('files')
export class FilesController {
  constructor(private readonly files: FilesService) {}

  /** The per-purpose permission is enforced in the service. */
  @Can() @RateLimit(120, 3600) @Post() @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 5 } }))
  upload(@Tenant() t: TenantContext, @Body() dto: FileTargetDto, @UploadedFile() file: Express.Multer.File, @Meta() m: RequestMeta) {
    return this.files.upload(t, dto.purpose, dto.entityId, file, m);
  }

  @Can() @Get()
  list(@Tenant() t: TenantContext, @Query() q: FileTargetDto) {
    return this.files.listFor(t, q.purpose, q.entityId);
  }

  @Can() @Get(':id/url')
  link(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string) {
    return this.files.link(t, id);
  }

  @Public() @Get('download/:id')
  @Header('Cross-Origin-Resource-Policy', 'cross-origin')
  download(@Param('id', UuidPipe) id: string, @Query('exp') exp: string, @Query('sig') sig: string) {
    return this.files.download(id, exp, sig);
  }
}
