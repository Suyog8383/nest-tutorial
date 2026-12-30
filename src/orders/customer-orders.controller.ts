import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Idempotent } from '@nestjs/idempotency';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
} from '@nestjs/swagger';
import { idSchema, pageOf, pageSchema } from '../common/page.js';
import type { Page, PageQuery } from '../common/page.js';
import type { User } from '../users/user.js';
import { OrderPolicy } from './order.policy.js';
import { orderSchema, placeOrderSchema } from './orders.schemas.js';
import type { Order, PlaceOrder } from './orders.schemas.js';
import { OrdersService } from './orders.service.js';

/** What a customer may do with their own orders. */
@ApiBearerAuth()
@Can(OrderPolicy, 'order')
@Controller('orders')
export class CustomerOrdersController {
  constructor(private readonly orders: OrdersService) {}

  /** The same key gets the same answer again, so a retry is safe. */
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'A new random id for each order. Send the same one when you retry.',
  })
  @ApiCreatedResponse({ standardSchema: orderSchema })
  @Idempotent({ required: true })
  @Post()
  place(
    @CurrentUser() user: User,
    @Body({ schema: placeOrderSchema }) body: PlaceOrder,
  ): Promise<Order> {
    return this.orders.place(user.id, body);
  }

  @ApiOkResponse({ standardSchema: pageOf(orderSchema) })
  @Get()
  list(
    @CurrentUser() user: User,
    @Query({ schema: pageSchema }) query: PageQuery,
  ): Promise<Page<Order>> {
    return this.orders.list({ by: 'customer', userId: user.id }, query);
  }

  @ApiOkResponse({ standardSchema: orderSchema })
  @Get(':id')
  get(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: number,
  ): Promise<Order> {
    return this.orders.get(id, { by: 'customer', userId: user.id });
  }

  @ApiOkResponse({ standardSchema: orderSchema })
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: number,
  ): Promise<Order> {
    return this.orders.perform('cancel', id, {
      by: 'customer',
      userId: user.id,
    });
  }
}
