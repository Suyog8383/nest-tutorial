import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
} from '@nestjs/swagger';
import { idSchema, pageOf, pageSchema } from '../common/page.js';
import type { Page, PageQuery } from '../common/page.js';
import type { User } from '../users/user.js';
import { DishPhotosService } from './dish-photos.service.js';
import { RestaurantPolicy } from './restaurant.policy.js';
import {
  dishSchema,
  menuSchema,
  ownedRestaurantSchema,
} from './restaurants.responses.js';
import type { Dish, Menu, OwnedRestaurant } from './restaurants.responses.js';
import {
  createDishSchema,
  createRestaurantSchema,
  updateDishSchema,
  updateRestaurantSchema,
} from './restaurants.schemas.js';
import type {
  CreateDish,
  CreateRestaurant,
  UpdateDish,
  UpdateRestaurant,
} from './restaurants.schemas.js';
import { RestaurantsService } from './restaurants.service.js';

/** What a restaurant owner may do with their own restaurants. */
@ApiBearerAuth()
@Can(RestaurantPolicy, 'manageOwn')
@Controller()
export class OwnerRestaurantsController {
  constructor(
    private readonly restaurants: RestaurantsService,
    private readonly photos: DishPhotosService,
  ) {}

  @ApiOkResponse({ standardSchema: pageOf(ownedRestaurantSchema) })
  @Get('me/restaurants')
  list(
    @CurrentUser() user: User,
    @Query({ schema: pageSchema }) query: PageQuery,
  ): Promise<Page<OwnedRestaurant>> {
    return this.restaurants.listOwned(user.id, query);
  }

  @ApiOkResponse({ standardSchema: menuSchema })
  @Get('me/restaurants/:id/menu')
  menu(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: number,
  ): Promise<Menu> {
    return this.restaurants.ownedMenu(user.id, id);
  }

  @ApiCreatedResponse({ standardSchema: ownedRestaurantSchema })
  @Post('restaurants')
  create(
    @CurrentUser() user: User,
    @Body({ schema: createRestaurantSchema }) body: CreateRestaurant,
  ): Promise<OwnedRestaurant> {
    return this.restaurants.create(user.id, body);
  }

  @ApiOkResponse({ standardSchema: ownedRestaurantSchema })
  @Patch('restaurants/:id')
  update(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: number,
    @Body({ schema: updateRestaurantSchema }) body: UpdateRestaurant,
  ): Promise<OwnedRestaurant> {
    return this.restaurants.update(user.id, id, body);
  }

  @ApiCreatedResponse({ standardSchema: dishSchema })
  @Post('restaurants/:id/dishes')
  addDish(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: number,
    @Body({ schema: createDishSchema }) body: CreateDish,
  ): Promise<Dish> {
    return this.restaurants.addDish(user.id, id, body);
  }

  @ApiOkResponse({ standardSchema: dishSchema })
  @Patch('restaurants/:id/dishes/:dishId')
  updateDish(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: number,
    @Param('dishId', { schema: idSchema }) dishId: number,
    @Body({ schema: updateDishSchema }) body: UpdateDish,
  ): Promise<Dish> {
    return this.restaurants.updateDish(user.id, id, dishId, body);
  }

  @ApiNoContentResponse()
  @Delete('restaurants/:id/dishes/:dishId')
  @HttpCode(204)
  deleteDish(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: number,
    @Param('dishId', { schema: idSchema }) dishId: number,
  ): Promise<void> {
    return this.restaurants.deleteDish(user.id, id, dishId);
  }

  /** JPEG, PNG or WebP, at most 5 MB. It replaces a photo the dish has. */
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['photo'],
      properties: { photo: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOkResponse({ standardSchema: dishSchema })
  @Put('restaurants/:id/dishes/:dishId/photo')
  @UseInterceptors(
    // Kept in memory, so nothing stays on our disk. Without the last two
    // limits, one request with thousands of text fields fills that memory.
    FileInterceptor('photo', {
      limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0, parts: 1 },
    }),
  )
  setPhoto(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: number,
    @Param('dishId', { schema: idSchema }) dishId: number,
    @UploadedFile() photo: Express.Multer.File | undefined,
  ): Promise<Dish> {
    if (!photo) {
      throw new BadRequestException('Send the photo as a file named "photo"');
    }
    return this.photos.replace(user.id, id, dishId, photo.buffer);
  }

  @ApiNoContentResponse()
  @Delete('restaurants/:id/dishes/:dishId/photo')
  @HttpCode(204)
  removePhoto(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: number,
    @Param('dishId', { schema: idSchema }) dishId: number,
  ): Promise<void> {
    return this.photos.remove(user.id, id, dishId);
  }
}
