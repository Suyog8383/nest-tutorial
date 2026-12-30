import { Controller, HttpCode, Param, Post } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';
import { idSchema } from '../common/page.js';
import { OrderPolicy } from './order.policy.js';
import { orderSchema } from './orders.schemas.js';
import type { Order } from './orders.schemas.js';
import { OrdersService } from './orders.service.js';

@ApiBearerAuth()
@Can(OrderPolicy, 'manageAll')
@Controller('admin/orders')
export class AdminOrdersController {
  constructor(private readonly orders: OrdersService) {}

  /** Stands in for the payment provider until phase 4, which removes it. */
  @ApiOkResponse({ standardSchema: orderSchema })
  @Post(':id/mark-paid')
  @HttpCode(200)
  markPaid(@Param('id', { schema: idSchema }) id: number): Promise<Order> {
    return this.orders.perform('markPaid', id, { by: 'admin' });
  }
}
