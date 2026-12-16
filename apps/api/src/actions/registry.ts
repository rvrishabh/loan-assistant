import type { ActionRegistry } from './pipeline/types';
import { makePrincipalPayment } from './definitions/payment';
import { requestHardshipPlan } from './definitions/hardship';
import { changeDueDate } from './definitions/dueDate';

/** The only place that knows which workflows exist. The pipeline takes this as a constructor argument. */
export const registry: ActionRegistry = {
  make_principal_payment: makePrincipalPayment,
  request_hardship_plan: requestHardshipPlan,
  change_due_date: changeDueDate,
};
