import { IsDateString } from 'class-validator';

export class StandupsQueryDto {
  @IsDateString()
  date!: string; // YYYY-MM-DD
}
