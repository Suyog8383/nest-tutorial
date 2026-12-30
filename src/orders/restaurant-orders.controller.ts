import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';
import { idSchema, pageOf } from '../common/page.js';
import type { Page } from '../common/page.js';
import type { User } from '../users/user.js';
import { OrderPolicy } from './order.policy.js';
import {
  listRestaurantOrdersSchema,
  restaurantOrderSchema,
} from './orders.schemas.js';
import type {
  ListRestaurantOrders,
  RestaurantOrder,
} from './orders.schemas.js';
import { OrdersService } from './orders.service.js';

/** What an owner may do with the orders of their own restaurant. */
@ApiBearerAuth()
@Can(OrderPolicy, 'handle')
@Controller('restaurants/:id/orders')
export class RestaurantOrdersController {
  constructor(private readonly orders: OrdersService) {}

  @ApiOkResponse({ standardSchema: pageOf(restaurantOrderSchema) })
  @Get()
  list(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: number,
    @Query({ schema: listRestaurantOrdersSchema }) query: ListRestaurantOrders,
  ): Promise<Page<RestaurantOrder>> {
    return this.orders.listForRestaurant(user.id, id, query);
  }

  @ApiOkResponse({ standardSchema: restaurantOrderSchema })
  @Post(':orderId/accept')
  @HttpCode(200)
  accept(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: number,
    @Param('orderId', { schema: idSchema }) orderId: number,
  ): Promise<RestaurantOrder> {
    return this.orders.performForRestaurant('accept', user.id, id, orderId);
  }

  @ApiOkResponse({ standardSchema: restaurantOrderSchema })
  @Post(':orderId/reject')
  @HttpCode(200)
  reject(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: number,
    @Param('orderId', { schema: idSchema }) orderId: number,
  ): Promise<RestaurantOrder> {
    return this.orders.performForRestaurant('reject', user.id, id, orderId);
  }

  @ApiOkResponse({ standardSchema: restaurantOrderSchema })
  @Post(':orderId/ready')
  @HttpCode(200)
  ready(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: number,
    @Param('orderId', { schema: idSchema }) orderId: number,
  ): Promise<RestaurantOrder> {
    return this.orders.performForRestaurant('markReady', user.id, id, orderId);
  }
}
