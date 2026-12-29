import { IsIn, IsUUID } from 'class-validator';
import { Purpose, PURPOSES } from './files.service';

export class FileTargetDto {
  @IsIn(PURPOSES as unknown as string[]) purpose: Purpose;
  @IsUUID() entityId: string;
}
