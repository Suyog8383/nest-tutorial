import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';
import { idSchema, pageOf, pageSchema } from '../common/page.js';
import type { Page, PageQuery } from '../common/page.js';
import { orderSchema } from '../orders/orders.schemas.js';
import type { Order } from '../orders/orders.schemas.js';
import type { User } from '../users/user.js';
import {
  availableOrdersSchema,
  listAvailableSchema,
} from './deliveries.schemas.js';
import type { AvailableOrders, ListAvailable } from './deliveries.schemas.js';
import { DeliveriesService } from './deliveries.service.js';
import { DeliveryPolicy } from './delivery.policy.js';

/** What a driver may do. */
@ApiBearerAuth()
@Can(DeliveryPolicy, 'deliver')
@Controller()
export class DeliveriesController {
  constructor(private readonly deliveries: DeliveriesService) {}

  @ApiOkResponse({ standardSchema: availableOrdersSchema })
  @Get('deliveries/available')
  listAvailable(
    @Query({ schema: listAvailableSchema }) query: ListAvailable,
  ): Promise<AvailableOrders> {
    return this.deliveries.listAvailable(query);
  }

  @ApiOkResponse({ standardSchema: pageOf(orderSchema) })
  @Get('me/deliveries')
  listMine(
    @CurrentUser() user: User,
    @Query({ schema: pageSchema }) query: PageQuery,
  ): Promise<Page<Order>> {
    return this.deliveries.listMine(user.id, query);
  }

  @ApiOkResponse({ standardSchema: orderSchema })
  @Post('deliveries/:orderId/claim')
  @HttpCode(200)
  claim(
    @CurrentUser() user: User,
    @Param('orderId', { schema: idSchema }) orderId: number,
  ): Promise<Order> {
    return this.deliveries.claim(user.id, orderId);
  }

  @ApiOkResponse({ standardSchema: orderSchema })
  @Post('deliveries/:orderId/pick-up')
  @HttpCode(200)
  pickUp(
    @CurrentUser() user: User,
    @Param('orderId', { schema: idSchema }) orderId: number,
  ): Promise<Order> {
    return this.deliveries.pickUp(user.id, orderId);
  }

  @ApiOkResponse({ standardSchema: orderSchema })
  @Post('deliveries/:orderId/deliver')
  @HttpCode(200)
  deliver(
    @CurrentUser() user: User,
    @Param('orderId', { schema: idSchema }) orderId: number,
  ): Promise<Order> {
    return this.deliveries.deliver(user.id, orderId);
  }
}
