import { InputType, Field, ArgsType, ID } from '@nestjs/graphql';
import { IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { OffsetPaginationArgs } from 'src/types/input-types.args';
import { WorkspaceType } from 'src/types/WorkspaceTypes';

@ArgsType()
export class FetchPublishedDocsArgs extends OffsetPaginationArgs {
  @IsNotEmpty()
  @Field(() => ID, {
    name: 'teamID',
    description: 'ID of the team',
  })
  teamID: string;

  @Field(() => ID, {
    name: 'collectionID',
    description: 'Id of the collection to add to',
    nullable: true,
  })
  @IsString()
  @IsOptional()
  collectionID: string | undefined;
}

@InputType()
export class CreatePublishedDocsArgs {
  @IsString()
  @IsNotEmpty()
  @Field({
    name: 'title',
    description: 'Title of the published document',
  })
  title: string;

  @IsEnum(WorkspaceType)
  @Field(() => WorkspaceType, {
    name: 'workspaceType',
    description: 'Type of the workspace (e.g., personal, team)',
  })
  workspaceType: WorkspaceType;

  @IsString()
  @Field({
    name: 'workspaceID',
    description: 'ID of the workspace',
  })
  workspaceID: string;

  @IsString()
  @IsNotEmpty()
  @Field({
    name: 'collectionID',
    description:
      'ID of the source (personal/team) collection from which to publish',
  })
  collectionID: string;

  @Field({
    name: 'environmentID',
    description:
      'ID of the environment to associate with the published document',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  environmentID?: string;
}

@InputType()
export class UpdatePublishedDocsArgs {
  @Field({
    name: 'title',
    description: 'Title of the published document',
    nullable: true,
  })
  @IsString()
  @IsOptional()
  title?: string;

  @Field({
    name: 'environmentID',
    description:
      'ID of the environment to associate with the published document. Pass null to remove the environment.',
    nullable: true,
  })
  @IsString()
  @IsOptional()
  environmentID?: string;
}
