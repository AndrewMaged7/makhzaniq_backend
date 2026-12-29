import { Injectable } from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { UpdateProfileDto } from '../auth/auth.dto';
import { UserPreferencesDto } from './users.dto';
import { UsersRepository } from './users.repository';

@Injectable()
export class UsersService {
  constructor(private readonly repo: UsersRepository, private readonly auth: AuthService) {}

  async profile(userId: string) {
    const user = await this.repo.withMemberships(userId);
    return {
      ...this.auth.publicUser(user),
      memberships: user.memberships.map((m) => ({
        membershipId: m.id, organizationId: m.organizationId, organizationName: m.organization.name, role: m.role.name,
      })),
    };
  }

  async update(userId: string, dto: UpdateProfileDto) {
    return this.auth.publicUser(await this.repo.update(userId, { name: dto.name, phone: dto.phone }));
  }

  async setPreferences(userId: string, dto: UserPreferencesDto) {
    const user = await this.repo.withMemberships(userId);
    const preferences = { ...(user.preferences as object), ...dto };
    await this.repo.update(userId, { preferences });
    return preferences;
  }
}
