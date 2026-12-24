import { IsOptional, IsString, IsDateString } from 'class-validator';
import { PageQueryDto } from '../../common/dto/page-query.dto';

export class HistoryQueryDto extends PageQueryDto {
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;

  @IsOptional()
  @IsString()
  userId?: string;

  @IsOptional()
  @IsString()
  keyword?: string;
}
