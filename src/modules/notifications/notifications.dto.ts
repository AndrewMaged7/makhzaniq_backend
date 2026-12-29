import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { PageQuery } from '../../common/pagination';
import { NOTIFICATION_TYPES, NotificationType } from './notifications.service';

export class NotificationQuery extends PageQuery {
  @IsOptional() @IsIn(['read', 'unread']) state?: 'read' | 'unread';
}
export class PreferenceDto {
  @IsIn(NOTIFICATION_TYPES as unknown as string[]) type: NotificationType;
  @IsBoolean() inApp: boolean;
  @IsBoolean() email: boolean;
  @IsOptional() @IsBoolean() push?: boolean;
}
export class PushTokenDto {
  @IsString() @MinLength(20) @MaxLength(4096) token: string;
  @IsIn(['android', 'ios']) platform: 'android' | 'ios';
}
