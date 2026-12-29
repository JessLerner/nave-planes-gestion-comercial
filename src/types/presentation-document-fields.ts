export const presentationMinuteFields = {
  branch: 'Sucursal de venta', paidAmount: 'Monto abonado acreditado', consumer: 'Tipo de consumidor',
  savingsModel: 'Modelo de ahorro', financing: 'Financiación',
  birthDate: 'Fecha de nacimiento', taxId: 'CUIL o CUIT', address: 'Domicilio',
  city: 'Ciudad', province: 'Provincia', postalCode: 'Código postal', contractPhone: 'Teléfono del contrato',
  email1: 'Mail 1', email2: 'Mail 2', contactWindow: 'Franja horaria de contacto',
  debitHolderDiffers: '¿El titular del débito automático difiere del titular del contrato?',
  usedCar: '¿Entrega auto usado?', tradeMode: 'Modalidad del usado', tradeCondition: 'Estado del usado',
  tradeBrand: 'Marca del usado', tradeModel: 'Modelo del usado', tradeVersion: 'Versión del usado',
  tradeYear: 'Año del usado', tradePlate: 'Patente', tradeMileage: 'Kilometraje',
  tradeDeclaredValue: 'Tasación declarada', tradeInfoAuto: 'Valor INFO AUTO', tradeSource: 'Origen del dato',
  subscriptionDiscount: '¿Tiene descuento en suscripción?', discountAmount: 'Importe autorizado',
  discountAuthorizedBy: 'Persona que autorizó el descuento',
} as const;
export const presentationReplacementFields = {
  replacementSubscription: 'Nueva SX', replacementClient: 'Cliente del contrato',
  replacementBrand: 'Marca del contrato', replacementModel: 'Modelo del contrato',
} as const;

export const presentationCashFields = {
  cashTransferAmount: 'Importe del traspaso de cash acreditado', cashInitialSubscription: 'SX inicial del traspaso',
  laposCompany: 'Empresa de pago LAPOS', cashCompany: 'Empresa de pago efectivo',
  transferCompany: 'Empresa de pago transferencia', mercadoPagoCompany: 'Empresa de pago Mercado Pago',
  paymentHolderDiffers: '¿El titular del medio de pago difiere del titular del plan?',
} as const;
export const presentationFieldChoices: Readonly<Record<string, readonly string[]>> = {
  consumer: ['Consumidor final', 'Responsable inscripto'],
  contactWindow: ['Por la mañana', 'Al mediodía', 'Por la tarde'],
  usedCar: ['Sí', 'No'], subscriptionDiscount: ['Sí', 'No'], paymentHolderDiffers: ['Sí', 'No'], debitHolderDiffers: ['Sí', 'No'],
  tradeMode: ['Llave x llave', 'No aplica'], tradeCondition: ['Sin prenda', 'Prendado', 'Otro'],
};
export type PresentationManualFields = Partial<Record<keyof typeof presentationMinuteFields | keyof typeof presentationCashFields | keyof typeof presentationReplacementFields, string>>;
