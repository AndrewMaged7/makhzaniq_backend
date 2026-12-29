import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';

const include = { _count: { select: { products: true } } } satisfies Prisma.CategoryInclude;

@Injectable()
export class CategoriesRepository {
  constructor(private readonly db: PrismaService) {}

  page(where: Prisma.CategoryWhereInput, skip: number, take: number) {
    return Promise.all([this.db.category.findMany({ where, include, orderBy: { name: 'asc' }, skip, take }), this.db.category.count({ where })]);
  }
  find(organizationId: string, id: string) {
    return this.db.category.findFirst({ where: { id, organizationId }, include });
  }
  create(organizationId: string, data: { name: string; description?: string }) {
    return this.db.category.create({ data: { ...data, organizationId } });
  }
  update(id: string, data: { name: string; description?: string }) {
    return this.db.category.update({ where: { id }, data });
  }
  async remove(organizationId: string, id: string, reassignTo?: string) {
    await this.db.$transaction([
      this.db.product.updateMany({ where: { organizationId, categoryId: id }, data: { categoryId: reassignTo ?? null } }),
      this.db.category.delete({ where: { id } }),
    ]);
  }
}
