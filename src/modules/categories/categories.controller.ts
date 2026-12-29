import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Meta, RequestMeta, Tenant, TenantContext } from '../../common/context';
import { Can } from '../../common/decorators';
import { PageQuery, UuidPipe } from '../../common/pagination';
import { CategoryDto, DeleteCategoryQuery } from './categories.dto';
import { CategoriesService } from './categories.service';

@ApiTags('Categories')
@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Can('product.read') @Get()
  list(@Tenant() t: TenantContext, @Query() q: PageQuery) {
    return this.categories.list(t, q);
  }
  @Can('category.manage') @Post()
  create(@Tenant() t: TenantContext, @Body() dto: CategoryDto, @Meta() m: RequestMeta) {
    return this.categories.create(t, dto, m);
  }
  @Can('category.manage') @Patch(':id')
  update(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Body() dto: CategoryDto, @Meta() m: RequestMeta) {
    return this.categories.update(t, id, dto, m);
  }
  @Can('category.manage') @Delete(':id')
  remove(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Query() q: DeleteCategoryQuery, @Meta() m: RequestMeta) {
    return this.categories.remove(t, id, q.reassignTo, m);
  }
}
