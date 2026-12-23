import {
  IsString,
  IsArray,
  IsInt,
  Min,
  Max,
  Matches,
  IsOptional,
  IsTimeZone,
  ArrayMinSize,
} from 'class-validator';

export class UpdateOnboardingDto {
  @IsString()
  @IsOptional()
  name?: string;

  @IsTimeZone({
    message: 'Use a time zone name such as Asia/Jakarta',
  })
  @IsOptional()
  timezone?: string;

  @IsString()
  @Matches(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/, {
    message: 'Must be HH:mm format',
  })
  @IsOptional()
  standupWindowStart?: string;

  @IsString()
  @Matches(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/, {
    message: 'Must be HH:mm format',
  })
  @IsOptional()
  standupWindowEnd?: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'Pick at least one working day' })
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  @IsOptional()
  workingDays?: number[];
}
