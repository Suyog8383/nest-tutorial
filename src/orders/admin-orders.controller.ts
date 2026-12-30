import { Controller, Get, Query } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';
import { pageOf } from '../common/page.js';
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
}
