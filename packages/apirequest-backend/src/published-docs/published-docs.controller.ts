import { Controller, Get, Header, Param, HttpCode, HttpStatus, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { PublishedDocsService } from './published-docs.service';
import * as E from 'fp-ts/Either';
import { throwHTTPErr } from 'src/utils';
import { PublishedDocs } from './published-docs.model';
import { ThrottlerBehindProxyGuard } from 'src/guards/throttler-behind-proxy.guard';

@ApiTags('Published Docs')
@Controller({ version: '1', path: 'published-docs' })
@UseGuards(ThrottlerBehindProxyGuard)
export class PublishedDocsController {
  constructor(private readonly publishedDocsService: PublishedDocsService) {}

  @Get(':slug/:hash/export/json')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'application/json; charset=utf-8')
  @Header('X-Content-Type-Options', 'nosniff')
  exportJSON(@Param('slug') slug: string, @Param('hash') hash: string) {
    return this.publishedDocsService.publicJSONText(slug, hash);
  }

  @Get(':slug')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get latest published documentation by slug',
    description:
      'Returns the latest version of published collection documentation by slug for unauthenticated users.',
  })
  @ApiResponse({
    status: 200,
    description: 'Successfully retrieved published documentation',
    type: () => PublishedDocs,
  })
  @ApiResponse({
    status: 404,
    description: 'Published documentation not found',
  })
  async getPublishedDocsBySlugLatest(@Param('slug') slug: string) {
    return this.publishedDocsService.publicDocument(slug);
  }

  @Get(':slug/:hash')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get published documentation by slug and snapshot hash',
    description:
      'Returns published collection documentation by slug and snapshot hash for unauthenticated users.',
  })
  @ApiResponse({
    status: 200,
    description: 'Successfully retrieved published documentation',
    type: () => PublishedDocs,
  })
  @ApiResponse({
    status: 404,
    description: 'Published documentation not found',
  })
  async getPublishedDocsBySlug(
    @Param('slug') slug: string,
    @Param('hash') hash: string,
  ) {
    return this.publishedDocsService.publicDocument(slug, hash);
  }

  @Get(':slug/:hash/history')
  @Header('Cache-Control', 'no-store')
  history(@Param('slug') slug: string) {
    return this.publishedDocsService.history({ slug });
  }

  @Get(':slug/:hash/history/:revision')
  @Header('Cache-Control', 'no-store')
  revision(@Param('slug') slug: string, @Param('revision') revision: string) {
    return this.publishedDocsService.history({ slug }, Number(revision));
  }

  @Get(':slug/:hash/outline')
  @Header('Cache-Control', 'no-store')
  async outline(@Param('slug') slug: string, @Param('hash') hash: string) {
    const result = await this.publishedDocsService.publishedOutline(slug, hash);
    if (E.isLeft(result))
      throwHTTPErr({ message: result.left, statusCode: HttpStatus.NOT_FOUND });
    return result.right;
  }

  @Get(':slug/:hash/sections/:id')
  @Header('Cache-Control', 'no-store')
  async section(@Param('slug') slug: string, @Param('hash') hash: string, @Param('id') id: string) {
    const result = await this.publishedDocsService.publishedSection(slug, hash, id);
    if (E.isLeft(result))
      throwHTTPErr({ message: result.left, statusCode: HttpStatus.NOT_FOUND });
    return result.right;
  }
}
