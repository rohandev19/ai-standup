import { IsString, Matches, MaxLength } from 'class-validator';
import { DaysQueryDto } from '../../common/dto/days-query.dto';

export class AskAiDto extends DaysQueryDto {
  @IsString()
  @Matches(/\S/, { message: 'Question cannot be empty' })
  @MaxLength(1000)
  question!: string;
}
