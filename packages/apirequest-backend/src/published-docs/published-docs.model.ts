import { ObjectType, Field, ID } from '@nestjs/graphql';
import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';

@ObjectType()
export class PublishedDocs {
  @Field(() => ID, {
    description: 'ID of the published API documentation',
  })
  @ApiProperty({
    description: 'ID of the published API documentation',
    example: 'doc_12345',
  })
  @Expose()
  id: string;

  @Field(() => ID, {
    description:
      'Slug of the published API documentation',
  })
  @ApiProperty({
    description:
      'Slug of the published API documentation',
    example: 'my-api-docs',
  })
  @Expose()
  slug: string;

  @Field({ description: 'Title of the published API documentation' })
  @ApiProperty({
    description: 'Title of the published API documentation',
    example: 'My API Documentation',
  })
  @Expose()
  title: string;

  @Field({
    description: 'URL where the published API documentation can be accessed',
  })
  @ApiProperty({
    description: 'URL where the published API documentation can be accessed',
    example: 'https://docs.example.com/api',
  })
  @Expose()
  url: string;

  @Field({
    description: 'Document tree structure associated with the documentation',
  })
  @ApiProperty({
    description: 'Document tree structure associated with the documentation',
    example:
      '{"id": "string", "name": "string", "folders": [], "requests": [], "data": "string"}',
  })
  @Expose()
  documentTree: string;

  @Field({
    description:
      'Type of workspace associated with the published documentation',
  })
  @ApiProperty({
    description:
      'Type of workspace associated with the published documentation',
    example: 'team',
  })
  workspaceType: string;

  @Field({
    description:
      'Workspace ID (of team/user ID) associated with the published documentation',
  })
  @ApiProperty({
    description:
      'Workspace ID (of team/user ID) associated with the published documentation',
    example: 'workspace_12345',
  })
  workspaceID: string;

  @Field({ description: 'Metadata of the documentation' })
  @ApiProperty({
    description: 'Metadata of the documentation',
    example: '{"author": "John Doe", "tags": ["api", "rest"]}',
  })
  @Expose()
  metadata: string;

  @Field({
    description: 'Name of the environment associated with the documentation',
    nullable: true,
  })
  @ApiProperty({
    description: 'Name of the environment associated with the documentation',
    example: 'Production',
    nullable: true,
  })
  @Expose()
  environmentName?: string;

  @Field({
    description:
      'Stringified JSON of the environment variables associated with the documentation',
    nullable: true,
  })
  @ApiProperty({
    description:
      'Stringified JSON of the environment variables associated with the documentation',
    example:
      '[{"key":"base_url","secret":false,"currentValue":"","initialValue":"https://api.example.com"}]',
    nullable: true,
  })
  @Expose()
  environmentVariables?: string;

  @Field({ description: 'Timestamp when the documentation was created' })
  @ApiProperty({
    description: 'Timestamp when the documentation was created',
    example: '2024-01-01T00:00:00.000Z',
  })
  @Expose()
  createdOn: Date;

  @Field({ description: 'Timestamp when the documentation was last updated' })
  @ApiProperty({
    description: 'Timestamp when the documentation was last updated',
    example: '2024-01-15T12:30:00.000Z',
  })
  @Expose()
  updatedOn: Date;
}

@ObjectType()
export class PublishedDocsCollection {
  @Field(() => ID, {
    description: 'ID of the collection',
  })
  @ApiProperty({
    description: 'ID of the collection',
    example: 'collection_12345',
  })
  id: string;

  @Field({
    description: 'Title of the collection',
  })
  @ApiProperty({
    description: 'Title of the collection',
    example: 'My API Collection',
  })
  title: string;
}
