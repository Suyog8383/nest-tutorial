import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';
import { idSchema, pageOf } from '../common/page.js';
import type { Page } from '../common/page.js';
import { OrderPolicy } from './order.policy.js';
import { listAllOrdersSchema, orderSchema } from './orders.schemas.js';
import type { ListAllOrders, Order } from './orders.schemas.js';
import { OrdersService } from './orders.service.js';

@ApiBearerAuth()
@Can(OrderPolicy, 'manageAll')
@Controller('admin/orders')
export class AdminOrdersController {
  constructor(private readonly orders: OrdersService) {}

  @ApiOkResponse({ standardSchema: pageOf(orderSchema) })
  @Get()
  list(
    @Query({ schema: listAllOrdersSchema }) query: ListAllOrders,
  ): Promise<Page<Order>> {
    return this.orders.list({ by: 'admin' }, query);
  }

  /** Stands in for the payment provider until phase 4, which removes it. */
  @ApiOkResponse({ standardSchema: orderSchema })
  @Post(':id/mark-paid')
  @HttpCode(200)
  markPaid(@Param('id', { schema: idSchema }) id: number): Promise<Order> {
    return this.orders.perform('markPaid', id, { by: 'admin' });
  }
}
