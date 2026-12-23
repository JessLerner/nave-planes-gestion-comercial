import React, { useState, useMemo, useEffect } from 'react';
import {
  Calendar,
  User,
  Hash,
  Car,
  Layers,
  DollarSign,
  AlertCircle,
  Check,
  Send,
  Users,
  Compass,
  ArrowRight,
  Sparkles,
  RefreshCw,
  Lock,
  UserCheck,
  Calculator,
} from 'lucide-react';
import {
  MarcaAuto,
  VentaFormData,
  ReferenceData,
  SenaOCompleta,
  ModalidadCuota,
  EntregaUsado,
  RespuestaSiNo,
  AUTORIZADORES_DESCUENTO,
  ModeloPlanItem,
} from './parteDiarioTypes';
import {
  formatNumberWithThousands,
  parseCurrencyInput,
  getTodayDateString,
  formatCurrency,
} from './parteDiarioFormatters';

interface ParteDiarioFormProps {
  referenceData: ReferenceData;
  onSubmit?: (formData: VentaFormData) => Promise<void>;
  isSubmitting: boolean;
  initialValues?: Partial<VentaFormData>;
  fixedTeamId?: string;
}

const getVehicleLabel = (item: Pick<ModeloPlanItem, 'vehiculo' | 'modelo'>) =>
  item.vehiculo?.trim() || item.modelo.trim().split(/\s+/)[0] || '';
const getVehicleKey = (item: Pick<ModeloPlanItem, 'vehiculo' | 'modelo'>) =>
  getVehicleLabel(item).toLocaleLowerCase();

interface ModeloYPlanOption {
  key: string;
  label: string;
  modelo: string;
  tipoPlan: string;
}

export const ParteDiarioForm: React.FC<ParteDiarioFormProps> = ({
  referenceData,
  onSubmit,
  isSubmitting,
  initialValues,
  fixedTeamId,
}) => {
  // Form State
  const [idVenta] = useState(() => crypto.randomUUID());
  const [fecha] = useState<string>(initialValues?.fecha || getTodayDateString());
  const [cliente, setCliente] = useState<string>(initialValues?.cliente || '');
  const [numSuscripcion, setNumSuscripcion] = useState<string>(initialValues?.numSuscripcion || '');
  const [marca, setMarca] = useState<MarcaAuto | ''>(initialValues?.marca || '');
  const [vehiculo, setVehiculo] = useState<string>(
    getVehicleKey({ modelo: initialValues?.modelo || '' })
  );
  const [modelo, setModelo] = useState<string>(initialValues?.modelo || '');
  const [tipoPlan, setTipoPlan] = useState<string>(initialValues?.tipoPlan || '');
  const [modalidadVisible, setModalidadVisible] = useState<'Normal' | 'Ultra' | ''>('');
  const [cantidadPagos, setCantidadPagos] = useState<'1' | '3' | ''>('');
  const modalidadCuota = useMemo<ModalidadCuota | ''>(() => {
    if (modalidadVisible === 'Ultra') return 'ultra';
    if (modalidadVisible === 'Normal' && cantidadPagos === '1') return 'normal_1';
    if (modalidadVisible === 'Normal' && cantidadPagos === '3') return 'normal_3';
    return '';
  }, [modalidadVisible, cantidadPagos]);

  // Valor Cuota #1: 100% automático, solo lectura
  const [valorCuota1, setValorCuota1] = useState<number | ''>(initialValues?.valorCuota1 || '');
  // Cta. Fábrica: 100% automático de Modelos_y_Precios (Solo lectura)
  const [ctaFabrica, setCtaFabrica] = useState<number | ''>(
    initialValues?.ctaFabrica !== undefined ? initialValues.ctaFabrica : ''
  );
  const [montoCobrado, setMontoCobrado] = useState<number | ''>(initialValues?.montoCobrado || '');
  const [debitoAutomatico, setDebitoAutomatico] = useState<RespuestaSiNo | ''>(
    initialValues?.debitoAutomatico || ''
  );

  // Condición de Cobro: Completa, Seña o Descuento Aprobado
  const [senaOCompleta, setSenaOCompleta] = useState<SenaOCompleta>(
    initialValues?.senaOCompleta || 'Completa'
  );
  const [autorizoDescuento, setAutorizoDescuento] = useState<string>(
    initialValues?.autorizoDescuento || ''
  );
  const [otroAutorizador, setOtroAutorizador] = useState<string>('');

  // 1. Valor Predeterminado (Default) en "Sí" para Entrega Usado
  const [entregaUsado, setEntregaUsado] = useState<EntregaUsado>(
    initialValues?.entregaUsado || 'Sí'
  );
  const [modeloUsado, setModeloUsado] = useState<string>(initialValues?.modeloUsado || '');
  const [anoUsado, setAnoUsado] = useState<number | ''>(initialValues?.anoUsado || '');
  const [valorInfoauto, setValorInfoauto] = useState<number | ''>(
    initialValues?.valorInfoauto || ''
  );
  const [valorToma, setValorToma] = useState<number | ''>(initialValues?.valorToma || '');

  // Team & Seller & Origin
  const [selectedTeam, setEquipoVenta] = useState<string>(initialValues?.equipoVenta || '');
  const equipoVenta = fixedTeamId ?? selectedTeam;
  const [vendedor, setVendedor] = useState<string>(initialValues?.vendedor || '');
  const [origenDato, setOrigenDato] = useState<string>(initialValues?.origenDato || '');

  // Field touched states
  const [touched, setTouched] = useState<Record<string, boolean>>({});

  const markTouched = (field: string) => {
    setTouched((prev) => ({ ...prev, [field]: true }));
  };

  // Sobrepauta = Monto Cobrado - Cta. Fábrica (Calculado automáticamente)
  const sobrepauta = useMemo<number | ''>(() => {
    if (typeof montoCobrado === 'number') {
      const baseFabrica =
        typeof ctaFabrica === 'number'
          ? ctaFabrica
          : typeof valorCuota1 === 'number'
          ? valorCuota1
          : 0;
      return montoCobrado - baseFabrica;
    }
    return '';
  }, [montoCobrado, ctaFabrica, valorCuota1]);

  const usadoPricing = referenceData.usadoPricing || { anioCorte: 2016, descuentoHastaCorte: 0.3, descuentoDesdeCorte: 0.25 };
  const descuentoUsado = typeof anoUsado === 'number'
    ? (anoUsado <= usadoPricing.anioCorte
      ? usadoPricing.descuentoHastaCorte
      : usadoPricing.descuentoDesdeCorte)
    : undefined;

  // La configuración llega de la pestaña Configuracion de Google Sheets.
  const cotizacionSugerida = useMemo<number | ''>(() => {
    if (typeof valorInfoauto === 'number' && valorInfoauto > 0) {
      return descuentoUsado === undefined ? '' : Math.round(valorInfoauto * (1 - descuentoUsado));
    }
    return '';
  }, [valorInfoauto, descuentoUsado]);

  // Las marcas salen del catálogo remoto para que una incorporación nueva
  // (por ejemplo, MG) quede disponible sin actualizar el código.
  const availableMarcas = useMemo(() => Array.from(new Set(
    referenceData.modelosYPrecios
      .map((item) => item.marca.trim().toUpperCase())
      .filter(Boolean)
  )).sort((a, b) => a.localeCompare(b)), [referenceData.modelosYPrecios]);

  // El primer selector muestra sólo el vehículo base. Las versiones y los planes
  // se eligen juntos después, sin alterar los valores originales del catálogo.
  const availableVehiculos = useMemo(() => {
    if (!marca) return [];
    const vehiclesByKey = new Map<string, string>();
    referenceData.modelosYPrecios
      .filter((item) => item.marca.toUpperCase() === marca.toUpperCase())
      .forEach((item) => {
        const nombreOriginal = getVehicleLabel(item);
        const key = getVehicleKey(item);
        if (nombreOriginal && !vehiclesByKey.has(key)) {
          vehiclesByKey.set(key, nombreOriginal);
        }
      });
    return Array.from(vehiclesByKey.entries())
      .map(([key, label]) => ({ key, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [marca, referenceData.modelosYPrecios]);

  const availableModelosYPlanes = useMemo<ModeloYPlanOption[]>(() => {
    if (!marca || !vehiculo) return [];
    return referenceData.modelosYPrecios
      .filter(
        (item) =>
          item.marca.toUpperCase() === marca.toUpperCase() &&
          getVehicleKey(item) === vehiculo
      )
      .map((item) => {
        const modeloOriginal = item.modelo.trim();
        const tipoPlanOriginal = item.tipoPlan.trim();
        const vehiculoOriginal = getVehicleLabel(item);
        const version = modeloOriginal.toLocaleLowerCase().startsWith(vehiculoOriginal.toLocaleLowerCase())
          ? modeloOriginal.slice(vehiculoOriginal.length).trim()
          : modeloOriginal;
        return {
          key: `${modeloOriginal}\u0000${tipoPlanOriginal}`,
          label: version ? `${version} · ${tipoPlanOriginal}` : tipoPlanOriginal,
          modelo: modeloOriginal,
          tipoPlan: tipoPlanOriginal,
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [marca, vehiculo, referenceData.modelosYPrecios]);

  const selectedCatalogItem = useMemo(() => referenceData.modelosYPrecios.find(
    (item) =>
      item.marca.toUpperCase() === marca.toUpperCase() &&
      item.modelo.toLowerCase() === modelo.toLowerCase() &&
      item.tipoPlan.toLowerCase() === tipoPlan.toLowerCase()
  ), [marca, modelo, tipoPlan, referenceData.modelosYPrecios]);

  const ultraDisponible = Number(selectedCatalogItem?.ultra) > 0;
  const isUltra = modalidadCuota === 'ultra';

  // 3. El importe depende de la modalidad elegida en el catálogo.
  useEffect(() => {
    if (selectedCatalogItem && modalidadCuota) {
      const match = selectedCatalogItem;
      if (match) {
        const cuotaSeleccionada = modalidadCuota === 'ultra'
          ? Number(match.ultra)
          : modalidadCuota === 'normal_1'
          ? Number(match.normal1)
          : Number(match.normal3);
        if (cuotaSeleccionada > 0) {
          setValorCuota1(cuotaSeleccionada);
        } else {
          setValorCuota1('');
        }
        const factoryCuota =
          match.ctaFabrica !== undefined && match.ctaFabrica > 0
            ? match.ctaFabrica
            : match.cuota1;
        setCtaFabrica(factoryCuota || '');
      } else {
        setValorCuota1('');
        setCtaFabrica('');
      }
    } else {
      setValorCuota1('');
      setCtaFabrica('');
    }
  }, [selectedCatalogItem, modalidadCuota]);

  // 4. NUEVA LÓGICA CONDICIONAL: Monto Cobrado -> Seña o Completa
  // Escenario A: Monto Cobrado >= Valor Cuota #1
  // -> Se autocompleta automáticamente en "Completa", se deshabilita para edición, y se ocultan campos de autorización.
  // Escenario B: Monto Cobrado < Valor Cuota #1
  // -> Se habilita para elegir entre "Seña" o "Descuento Aprobado".
  const isMontoCobradoMenorACuota = useMemo(() => {
    if (typeof montoCobrado === 'number' && typeof valorCuota1 === 'number' && valorCuota1 > 0) {
      return montoCobrado < valorCuota1;
    }
    return false;
  }, [montoCobrado, valorCuota1]);

  useEffect(() => {
    if (typeof montoCobrado === 'number' && typeof valorCuota1 === 'number' && valorCuota1 > 0) {
      if (isUltra || montoCobrado >= valorCuota1) {
        // Escenario A: Cobro completo o superior
        setSenaOCompleta('Completa');
        setAutorizoDescuento('');
        setOtroAutorizador('');
      } else {
        // Escenario B: Cobro menor a cuota 1 -> Debe ser Seña o Descuento Aprobado
        if (senaOCompleta === 'Completa') {
          setSenaOCompleta('Seña');
        }
      }
    }
  }, [montoCobrado, valorCuota1, senaOCompleta, isUltra]);

  // Manejo de cascada al cambiar Marca
  const handleMarcaChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newMarca = e.target.value as MarcaAuto;
    setMarca(newMarca);
    setVehiculo('');
    setModelo('');
    setTipoPlan('');
    setModalidadVisible('');
    setCantidadPagos('');
    setValorCuota1('');
    setCtaFabrica('');
    setMontoCobrado('');
    setSenaOCompleta('Completa');
    setAutorizoDescuento('');
    markTouched('marca');
  };

  const handleVehiculoChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setVehiculo(e.target.value);
    setModelo('');
    setTipoPlan('');
    setModalidadVisible('');
    setCantidadPagos('');
    setValorCuota1('');
    setCtaFabrica('');
    setMontoCobrado('');
    setSenaOCompleta('Completa');
    setAutorizoDescuento('');
    markTouched('vehiculo');
  };

  const handleModeloYPlanChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const selected = availableModelosYPlanes.find((option) => option.key === e.target.value);
    setModelo(selected?.modelo || '');
    setTipoPlan(selected?.tipoPlan || '');
    setModalidadVisible('');
    setCantidadPagos('');
    setMontoCobrado('');
    setSenaOCompleta('Completa');
    setAutorizoDescuento('');
    markTouched('modelo');
    markTouched('tipoPlan');
  };

  // Filtrado de Vendedores según Equipo de Venta (Supervisor)
  const availableVendedores = useMemo(() => {
    if (!equipoVenta) return [];
    const team = referenceData.equiposDeVenta.find(
      (eq) => eq.id === equipoVenta
    );
    return team ? team.vendedores : [];
  }, [equipoVenta, referenceData.equiposDeVenta]);

  const handleEquipoChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newEquipo = e.target.value;
    setEquipoVenta(newEquipo);
    setVendedor('');
    markTouched('equipoVenta');
  };

  // Validación de campos requeridos y coherencia de datos
  const validationErrors = useMemo(() => {
    const errors: string[] = [];

    if (!fecha) errors.push('Fecha');
    if (!cliente.trim()) errors.push('Cliente');
    if (!numSuscripcion.trim()) errors.push('Nº Suscripción/DNI');

    if (!marca) errors.push('Marca');
    if (!modelo) errors.push('Modelo');
    if (!tipoPlan) errors.push('Tipo de Plan');
    if (!modalidadVisible) errors.push('Modalidad de cuota');
    if (modalidadVisible === 'Normal' && !cantidadPagos) errors.push('Cantidad de pagos');
    if (valorCuota1 === '' || valorCuota1 <= 0) errors.push('Valor Cuota #1 (requiere Marca, Modelo y Plan)');
    if (montoCobrado === '' || montoCobrado <= 0) errors.push('Monto Cobrado');
    if (isUltra && isMontoCobradoMenorACuota) errors.push('Ultra requiere pago completo');
    if (!debitoAutomatico) errors.push('Débito automático');

    // Validación de Descuento Aprobado
    if (isMontoCobradoMenorACuota && senaOCompleta === 'Descuento Aprobado') {
      if (!autorizoDescuento) {
        errors.push('Autorizador del descuento');
      } else if (autorizoDescuento === 'Otro' && !otroAutorizador.trim()) {
        errors.push('Especificar nombre en Otro');
      }
    }

    // Validación de Usado (default 'Sí')
    if (entregaUsado === 'Sí') {
      if (!modeloUsado.trim()) errors.push('Modelo Usado');
      if (!anoUsado || anoUsado < 1980 || anoUsado > new Date().getFullYear() + 1)
        errors.push('Año Usado válido');
      if (valorInfoauto === '' || valorInfoauto <= 0) errors.push('Valor Infoauto');
      if (valorToma === '' || valorToma <= 0) errors.push('Valor Toma');
    }

    if (!referenceData.equiposDeVenta.some(team => team.id === equipoVenta)) errors.push('Equipo de Venta vigente');
    if (!availableVendedores.some(item => item.id === vendedor)) errors.push('Vendedor activo del equipo');
    if (!origenDato) errors.push('Origen del Dato');

    return errors;
  }, [
    fecha,
    cliente,
    numSuscripcion,
    marca,
    modelo,
    tipoPlan,
    modalidadVisible,
    cantidadPagos,
    valorCuota1,
    montoCobrado,
    debitoAutomatico,
    isMontoCobradoMenorACuota,
    isUltra,
    senaOCompleta,
    autorizoDescuento,
    otroAutorizador,
    entregaUsado,
    modeloUsado,
    anoUsado,
    valorInfoauto,
    valorToma,
    equipoVenta,
    vendedor,
    availableVendedores,
    referenceData.equiposDeVenta,
    origenDato,
  ]);

  const isFormValid = validationErrors.length === 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSubmit || !isFormValid || isSubmitting) return;

    const finalAutorizador =
      senaOCompleta === 'Descuento Aprobado'
        ? autorizoDescuento === 'Otro'
          ? `Otro: ${otroAutorizador.trim()}`
          : autorizoDescuento
        : '';

    const finalMontoCobrado = typeof montoCobrado === 'number' ? montoCobrado : 0;

    // Resolución garantizada de Cta. Fábrica desde estado o referencia directa
    let resolvedCtaFabrica = typeof ctaFabrica === 'number' && ctaFabrica > 0 ? ctaFabrica : 0;
    if (!resolvedCtaFabrica && marca && modelo && tipoPlan) {
      const match = referenceData.modelosYPrecios.find(
        (item) =>
          item.marca.toUpperCase() === marca.toUpperCase() &&
          item.modelo.toLowerCase() === modelo.toLowerCase() &&
          item.tipoPlan.toLowerCase() === tipoPlan.toLowerCase()
      );
      if (match) {
        resolvedCtaFabrica = Number(match.cuota1 ?? match.ctaFabrica) || 0;
      }
    }
    if (!resolvedCtaFabrica) {
      resolvedCtaFabrica = 0;
    }

    // Sobrepauta = Monto Cobrado - Cta. Fábrica
    const resolvedSobrepauta =
      typeof sobrepauta === 'number' ? sobrepauta : finalMontoCobrado - resolvedCtaFabrica;

    const payload: VentaFormData = {
      idVenta,
      fecha,
      cliente: cliente.trim(),
      numSuscripcion: numSuscripcion.trim(),
      marca,
      vehiculo: selectedCatalogItem?.vehiculo?.trim()
        || availableVehiculos.find((item) => item.key === vehiculo)?.label
        || '',
      modelo,
      tipoPlan,
      modalidadCuota: modalidadCuota as ModalidadCuota,
      senaOCompleta,
      autorizoDescuento: finalAutorizador,
      valorCuota1: typeof valorCuota1 === 'number' ? valorCuota1 : 0,
      cuota1: resolvedCtaFabrica,
      ctaFabrica: resolvedCtaFabrica,
      sobrepauta: resolvedSobrepauta,
      montoCobrado: finalMontoCobrado,
      entregaUsado,
      modeloUsado: entregaUsado === 'Sí' ? modeloUsado.trim() : '',
      anoUsado: entregaUsado === 'Sí' && typeof anoUsado === 'number' ? anoUsado : '',
      valorInfoauto: entregaUsado === 'Sí' && typeof valorInfoauto === 'number' ? valorInfoauto : '',
      cotizacionSugerida: entregaUsado === 'Sí' && typeof cotizacionSugerida === 'number' ? cotizacionSugerida : '',
      debitoAutomatico: debitoAutomatico as RespuestaSiNo,
      valorToma: entregaUsado === 'Sí' && typeof valorToma === 'number' ? valorToma : '',
      equipoVenta,
      vendedor,
      origenDato,
    };

    await onSubmit(payload);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5 pb-16">
      {/* SECCIÓN 1: DATOS DE LA OPERACIÓN Y CLIENTE */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 sm:p-5 shadow-sm">
        <div className="flex items-center gap-2 mb-4">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
            <User className="h-4 w-4" />
          </div>
          <h2 className="text-sm font-bold tracking-wide text-white uppercase">
            1. Datos del Cliente y Suscripción (Clave Principal)
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {/* 1. Fecha */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center gap-1.5">
              <Calendar className="h-3.5 w-3.5 text-slate-400" />
              1. Fecha de Carga *
            </label>
            <input
              type="date"
              id="input-fecha"
              value={fecha}
              readOnly
              className="w-full rounded-xl border border-slate-700 bg-slate-800/90 px-3.5 py-2.5 text-sm text-white focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 transition"
              required
            />
          </div>

          {/* 2. Cliente */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center gap-1.5">
              <User className="h-3.5 w-3.5 text-slate-400" />
              2. Nombre y Apellido del Cliente *
            </label>
            <input
              type="text"
              id="input-cliente"
              value={cliente}
              onBlur={() => markTouched('cliente')}
              onChange={(e) => setCliente(e.target.value)}
              placeholder="Ej: Marcelo Gómez"
              className={`w-full rounded-xl border px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-1 transition ${
                touched.cliente && !cliente.trim()
                  ? 'border-red-500 bg-red-950/20 focus:border-red-500 focus:ring-red-500'
                  : 'border-slate-700 bg-slate-800/90 focus:border-emerald-500 focus:ring-emerald-500'
              }`}
              required
            />
          </div>

          {/* 3. Identificador comercial de origen */}
          <div>
            <label htmlFor="input-num-suscripcion" className="block text-xs font-semibold text-slate-300 mb-1.5">
              <span className="flex items-center gap-1.5">
                <Hash className="h-3.5 w-3.5 text-emerald-400" />
                3. Nº Suscripción/DNI *
              </span>
            </label>
            <input
              type="text"
              id="input-num-suscripcion"
              value={numSuscripcion}
              onBlur={() => markTouched('numSuscripcion')}
              onChange={(e) => setNumSuscripcion(e.target.value)}
              placeholder="Ej: 849201"
              maxLength={160}
              required
              className="w-full rounded-xl border border-slate-700 bg-slate-800/90 px-3.5 py-2.5 text-sm font-mono text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:border-emerald-500 focus:ring-emerald-500 transition"
            />
          </div>
        </div>
      </div>

      {/* SECCIÓN 2: VEHÍCULO, PLAN Y VALORES (CASCADA DINÁMICA & LÓGICA DE PRECIOS) */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 sm:p-5 shadow-sm">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-500/15 text-blue-400">
              <Car className="h-4 w-4" />
            </div>
            <h2 className="text-sm font-bold tracking-wide text-white uppercase">
              2. Selección de Vehículo y Condición de Pago
            </h2>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {/* 4. Marca */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              4. Marca *
            </label>
            <select
              id="select-marca"
              value={marca}
              onChange={handleMarcaChange}
              className={`w-full rounded-xl border px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-1 transition ${
                !marca
                  ? 'border-slate-700 bg-slate-800/90 text-slate-400'
                  : 'border-emerald-500/60 bg-slate-800 text-white font-medium focus:ring-emerald-500'
              }`}
              required
            >
              <option value="">-- Seleccionar Marca --</option>
              {availableMarcas.map((m) => (
                <option key={m} value={m} className="bg-slate-900 text-white">
                  {m}
                </option>
              ))}
            </select>
          </div>

          {/* 5. Vehículo base (Dependiente de Marca) */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center justify-between">
              <span>5. Vehículo *</span>
              {marca && (
                <span className="text-[10px] text-emerald-400 font-normal">
                  {availableVehiculos.length} opciones
                </span>
              )}
            </label>
            <select
              id="select-vehiculo"
              value={vehiculo}
              disabled={!marca}
              onChange={handleVehiculoChange}
              className={`w-full rounded-xl border px-3.5 py-2.5 text-sm focus:outline-none focus:ring-1 transition ${
                !marca
                  ? 'border-slate-800 bg-slate-900/50 text-slate-600 cursor-not-allowed'
                  : !vehiculo
                  ? 'border-slate-700 bg-slate-800/90 text-slate-400'
                  : 'border-emerald-500/60 bg-slate-800 text-white font-medium focus:ring-emerald-500'
              }`}
              required
            >
              <option value="">
                {!marca ? 'Primero elija Marca' : '-- Seleccionar Vehículo --'}
              </option>
              {availableVehiculos.map((vehicle) => (
                <option key={vehicle.key} value={vehicle.key} className="bg-slate-900 text-white">
                  {vehicle.label}
                </option>
              ))}
            </select>
          </div>

          {/* 6. Versión y plan (Dependiente del vehículo) */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center justify-between">
              <span>6. Modelo y Tipo de Plan *</span>
              {vehiculo && (
                <span className="text-[10px] text-emerald-400 font-normal">
                  {availableModelosYPlanes.length} opciones
                </span>
              )}
            </label>
            <select
              id="select-modelo-plan"
              value={modelo && tipoPlan ? `${modelo.trim()}\u0000${tipoPlan.trim()}` : ''}
              disabled={!vehiculo}
              onChange={handleModeloYPlanChange}
              className={`w-full rounded-xl border px-3.5 py-2.5 text-sm focus:outline-none focus:ring-1 transition ${
                !vehiculo
                  ? 'border-slate-800 bg-slate-900/50 text-slate-600 cursor-not-allowed'
                  : !modelo || !tipoPlan
                  ? 'border-slate-700 bg-slate-800/90 text-slate-400'
                  : 'border-emerald-500/60 bg-slate-800 text-white font-semibold focus:ring-emerald-500'
              }`}
              required
            >
              <option value="">
                {!vehiculo ? 'Primero elija Vehículo' : '-- Seleccionar Modelo y Plan --'}
              </option>
              {availableModelosYPlanes.map((option) => (
                <option key={option.key} value={option.key} className="bg-slate-900 text-white">
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Separador sutil */}
        <div className="my-4 border-t border-slate-800/80" />

        {/* 7, 8 y 9: modalidad, valores financieros y cobro */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">7. Modalidad de cuota *</label>
            <select
              id="select-modalidad-cuota"
              value={modalidadVisible}
              disabled={!selectedCatalogItem}
              onChange={(e) => {
                const value = e.target.value as 'Normal' | 'Ultra' | '';
                setModalidadVisible(value);
                setCantidadPagos('');
                setMontoCobrado('');
                setSenaOCompleta('Completa');
                setAutorizoDescuento('');
                setOtroAutorizador('');
                markTouched('modalidadCuota');
              }}
              className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2.5 text-sm text-white disabled:cursor-not-allowed disabled:opacity-50"
              required
            >
              <option value="">{!selectedCatalogItem ? 'Primero elija Modelo y Plan' : '-- Elegir modalidad --'}</option>
              <option value="Normal">Normal</option>
              <option value="Ultra" disabled={!ultraDisponible}>Ultra{!ultraDisponible ? ' (no disponible)' : ''}</option>
            </select>
            <p className="mt-1 text-[11px] text-slate-400">Define el valor oficial de la cuota #1.</p>
          </div>
          {modalidadVisible === 'Normal' && (
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">Cantidad de pagos *</label>
              <select id="select-cantidad-pagos" value={cantidadPagos} onChange={(e) => {
                setCantidadPagos(e.target.value as '1' | '3' | '');
                setMontoCobrado(''); setSenaOCompleta('Completa'); setAutorizoDescuento(''); setOtroAutorizador(''); markTouched('cantidadPagos');
              }} className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2.5 text-sm text-white" required>
                <option value="">-- Elegir cantidad --</option><option value="1">1 pago</option><option value="3">3 pagos</option>
              </select>
              <p className="mt-1 text-[11px] text-slate-400">Seleccioná la alternativa comercial Normal.</p>
            </div>
          )}
          {/* 8. Valor Cuota #1 (100% Automático de catálogo - Solo Lectura) */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center justify-between">
              <span className="flex items-center gap-1">
                <DollarSign className="h-3.5 w-3.5 text-emerald-400" />
                8. Valor Cuota #1 (Catálogo)
              </span>
              <span className="inline-flex items-center gap-1 text-[10px] text-slate-300 bg-slate-800 px-1.5 py-0.5 rounded border border-slate-700">
                <Lock className="h-2.5 w-2.5 text-slate-400" /> Solo Lectura
              </span>
            </label>
            <div className="relative">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                $
              </span>
              <input
                type="text"
                id="input-valor-cuota-1"
                value={formatNumberWithThousands(valorCuota1)}
                readOnly
                disabled
                placeholder="Automático según Plan"
                className="w-full rounded-xl border border-slate-700/60 bg-slate-950/70 pl-8 pr-3.5 py-2.5 text-sm font-bold font-mono text-slate-200 cursor-not-allowed select-none"
              />
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              {valorCuota1 !== ''
                ? 'Valor oficial fijado automáticamente por lista de precios.'
                : 'Selecciona Marca, Modelo y Plan para cargar el valor.'}
            </p>
          </div>

          {/* 9. Monto Cobrado (Moneda $, Obligatorio) */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center justify-between">
              <span className="flex items-center gap-1 text-emerald-400">
                <DollarSign className="h-3.5 w-3.5 text-emerald-400" />
                9. Monto Cobrado *
              </span>
              {typeof valorCuota1 === 'number' && valorCuota1 > 0 && (
                <button
                  type="button"
                  onClick={() => setMontoCobrado(valorCuota1)}
                  className="text-[10px] text-emerald-400 underline hover:text-emerald-300"
                >
                  Cobro 100% Cuota
                </button>
              )}
            </label>
            <div className="relative">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-emerald-400">
                $
              </span>
              <input
                type="text"
                id="input-monto-cobrado"
                value={formatNumberWithThousands(montoCobrado)}
                onBlur={() => markTouched('montoCobrado')}
                onChange={(e) => {
                  const num = parseCurrencyInput(e.target.value);
                  setMontoCobrado(num > 0 ? num : '');
                }}
                placeholder="0"
                className={`w-full rounded-xl border pl-8 pr-3.5 py-2.5 text-sm font-bold font-mono text-emerald-300 placeholder-slate-600 focus:outline-none focus:ring-1 transition ${
                  touched.montoCobrado && (montoCobrado === '' || montoCobrado <= 0)
                    ? 'border-red-500 bg-red-950/20 focus:border-red-500 focus:ring-red-500'
                    : 'border-emerald-500/70 bg-slate-800/90 focus:border-emerald-400 focus:ring-emerald-400'
                }`}
                required
              />
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              Efectivo o transferencia cobrada al cliente.
            </p>
          </div>

          {/* 10. Seña, Completa o Descuento Aprobado (Lógica Condicional de Montos) */}
          <div className="sm:col-span-3">
            <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center justify-between">
              <span>10. Seña o Completa *</span>
              {!isMontoCobradoMenorACuota && typeof valorCuota1 === 'number' && valorCuota1 > 0 && typeof montoCobrado === 'number' && montoCobrado >= valorCuota1 ? (
                <span className="text-[10px] text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded border border-emerald-500/20">
                  Auto: Completa (Cobro &ge; Cuota)
                </span>
              ) : isMontoCobradoMenorACuota ? (
                <span className="text-[10px] text-amber-300 bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20">
                  Cobro &lt; Cuota 1
                </span>
              ) : null}
            </label>

            {/* Escenario A: Monto Cobrado >= Valor Cuota #1 -> Deshabilitado en "Completa" */}
            {isUltra ? (
              <div className="rounded-xl border border-violet-500/40 bg-violet-500/10 py-2.5 px-3 text-xs font-bold text-violet-200">
                Ingreso Ultra: solo pago completo
              </div>
            ) : !isMontoCobradoMenorACuota ? (
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 py-2.5 px-3 flex items-center justify-between text-xs font-bold text-emerald-300">
                <div className="flex items-center gap-1.5">
                  <Check className="h-4 w-4 text-emerald-400" />
                  <span>Completa (Fijado automáticamente)</span>
                </div>
                <Lock className="h-3.5 w-3.5 text-emerald-400/60" />
              </div>
            ) : (
              /* Escenario B: Monto Cobrado < Valor Cuota #1 -> Habilitado para elegir entre "Seña" o "Descuento Aprobado" */
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  id="btn-cobro-sena"
                  onClick={() => {
                    setSenaOCompleta('Seña');
                    setAutorizoDescuento('');
                    setOtroAutorizador('');
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border py-2.5 text-xs font-bold transition ${
                    senaOCompleta === 'Seña'
                      ? 'border-blue-500 bg-blue-500/20 text-blue-300 ring-1 ring-blue-500'
                      : 'border-slate-700 bg-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {senaOCompleta === 'Seña' && <Check className="h-3.5 w-3.5" />}
                  Seña
                </button>
                <button
                  type="button"
                  id="btn-cobro-descuento"
                  onClick={() => setSenaOCompleta('Descuento Aprobado')}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border py-2.5 text-xs font-bold transition ${
                    senaOCompleta === 'Descuento Aprobado'
                      ? 'border-amber-500 bg-amber-500/20 text-amber-300 ring-1 ring-amber-500'
                      : 'border-slate-700 bg-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {senaOCompleta === 'Descuento Aprobado' && <Check className="h-3.5 w-3.5" />}
                  Descuento Aprobado
                </button>
              </div>
            )}
            <p className="mt-1 text-[11px] text-slate-400">
              {!isMontoCobradoMenorACuota
                ? 'Al cubrir o superar la cuota #1, el plan califica como suscripción Completa.'
                : 'Monto inferior a la cuota #1: elige si es Seña de reserva o Descuento Aprobado.'}
            </p>
          </div>

          {/* Débito automático */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Débito automático *
            </label>
            <select
              id="select-debito-automatico"
              value={debitoAutomatico}
              onChange={(e) => {
                setDebitoAutomatico(e.target.value as RespuestaSiNo | '');
                markTouched('debitoAutomatico');
              }}
              className={`w-full rounded-xl border px-3.5 py-2.5 text-sm focus:outline-none focus:ring-1 transition ${
                touched.debitoAutomatico && !debitoAutomatico
                  ? 'border-red-500 bg-red-950/20 text-white focus:ring-red-500'
                  : debitoAutomatico
                  ? 'border-emerald-500/60 bg-slate-800 text-white font-medium focus:ring-emerald-500'
                  : 'border-slate-700 bg-slate-800/90 text-slate-400'
              }`}
              required
            >
              <option value="">-- Seleccionar --</option>
              <option value="Sí">Sí</option>
              <option value="No">No</option>
            </select>
            <p className="mt-1 text-[11px] text-slate-400">Campo obligatorio para cada operación.</p>
          </div>
        </div>

        {/* CAMPO DINÁMICO CONDICIONAL: ¿Quién autorizó el descuento? */}
        {isMontoCobradoMenorACuota && senaOCompleta === 'Descuento Aprobado' && (
          <div className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 animate-in fade-in slide-in-from-top-2 duration-200">
            <div className="flex items-center gap-2 mb-2 text-xs font-bold text-amber-300">
              <UserCheck className="h-4 w-4 text-amber-400" />
              <span>Autorización de Descuento en Cuota #1</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-200 mb-1.5">
                  ¿Quién autorizó el descuento? *
                </label>
                <select
                  id="select-autorizo-descuento"
                  value={autorizoDescuento}
                  onChange={(e) => setAutorizoDescuento(e.target.value)}
                  className="w-full rounded-xl border border-amber-500/60 bg-slate-800 px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none focus:ring-1 focus:ring-amber-400 transition"
                  required
                >
                  <option value="">-- Seleccionar Gerencia / Responsable --</option>
                  {AUTORIZADORES_DESCUENTO.map((aut) => (
                    <option key={aut} value={aut} className="bg-slate-900 text-white">
                      {aut}
                    </option>
                  ))}
                </select>
              </div>

              {autorizoDescuento === 'Otro' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-200 mb-1.5">
                    Especificar Nombre del Autorizador *
                  </label>
                  <input
                    type="text"
                    id="input-otro-autorizador"
                    value={otroAutorizador}
                    onChange={(e) => setOtroAutorizador(e.target.value)}
                    placeholder="Nombre y cargo de quien autorizó"
                    className="w-full rounded-xl border border-amber-500/60 bg-slate-800 px-3.5 py-2.5 text-sm text-white placeholder-slate-400 focus:border-amber-400 focus:outline-none focus:ring-1 focus:ring-amber-400 transition"
                    required
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* SECCIÓN 3: TOMA DE AUTO USADO (DEFAULT "SÍ", CAMPOS VISIBLES Y OBLIGATORIOS POR DEFECTO) */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 sm:p-5 shadow-sm transition">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
          <div className="flex items-center gap-2">
            <div
              className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
                entregaUsado === 'Sí'
                  ? 'bg-amber-500/20 text-amber-400'
                  : 'bg-slate-800 text-slate-400'
              }`}
            >
              <Car className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold tracking-wide text-white uppercase">
                3. Entrega de Vehículo Usado (Predeterminado: Sí)
              </h2>
              <p className="text-xs text-slate-400">
                Los campos de usado vienen activos por defecto para evitar omisiones involuntarias.
              </p>
            </div>
          </div>

          {/* 10. Switch / Radio: ¿Entrega Usado? (Default: Sí) */}
          <div className="flex items-center gap-2 bg-slate-800 p-1 rounded-xl border border-slate-700 w-fit">
            <button
              type="button"
              id="btn-usado-si"
              onClick={() => setEntregaUsado('Sí')}
              className={`rounded-lg px-4 py-1.5 text-xs font-bold transition ${
                entregaUsado === 'Sí'
                  ? 'bg-amber-500 text-slate-950 shadow font-extrabold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Sí, Entrega Usado
            </button>
            <button
              type="button"
              id="btn-usado-no"
              onClick={() => {
                setEntregaUsado('No');
                setModeloUsado('');
                setAnoUsado('');
                setValorInfoauto('');
                setValorToma('');
              }}
              className={`rounded-lg px-4 py-1.5 text-xs font-bold transition ${
                entregaUsado === 'No'
                  ? 'bg-slate-700 text-white shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              No
            </button>
          </div>
        </div>

        {/* Campos Condicionales Desplegables */}
        {entregaUsado === 'Sí' ? (
          <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 animate-in fade-in slide-in-from-top-2 duration-200">
            <div className="mb-3 flex items-center gap-2 text-xs font-medium text-amber-300">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>
                Campos obligatorios requeridos para la toma de unidad usada en parte de pago.
              </span>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-6">
              {/* 11. Modelo Usado */}
              <div className="sm:col-span-4">
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  11. Modelo Usado (Marca, Versión) *
                </label>
                <input
                  type="text"
                  id="input-modelo-usado"
                  value={modeloUsado}
                  onChange={(e) => setModeloUsado(e.target.value)}
                  placeholder="Ej: Chevrolet Onix 1.4 LTZ"
                  className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none focus:ring-1 focus:ring-amber-400 transition"
                  required={entregaUsado === 'Sí'}
                />
              </div>

              {/* 12. Año Usado */}
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  12. Año *
                </label>
                <input
                  type="number"
                  id="input-ano-usado"
                  min="1980"
                  max={new Date().getFullYear() + 1}
                  value={anoUsado}
                  onChange={(e) => {
                    const val = e.target.value ? parseInt(e.target.value, 10) : '';
                    setAnoUsado(val);
                  }}
                  placeholder="Ej: 2019"
                  className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2.5 text-sm font-mono text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none focus:ring-1 focus:ring-amber-400 transition"
                  required={entregaUsado === 'Sí'}
                />
              </div>

              {/* 13. Valor Infoauto */}
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  13. Valor Infoauto *
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                    $
                  </span>
                  <input
                    type="text"
                    id="input-valor-infoauto"
                    value={formatNumberWithThousands(valorInfoauto)}
                    onChange={(e) => {
                      const num = parseCurrencyInput(e.target.value);
                      setValorInfoauto(num > 0 ? num : '');
                    }}
                    placeholder="0"
                    className="w-full rounded-xl border border-slate-700 bg-slate-800 pl-7 pr-3 py-2.5 text-sm font-mono text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none focus:ring-1 focus:ring-amber-400 transition"
                    required={entregaUsado === 'Sí'}
                  />
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  Tasación de lista Infoauto.
                </p>
              </div>

              {/* Cotización Sugerida, configurada desde Google Sheets */}
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center justify-between">
                  <span className="flex items-center gap-1 text-amber-300">
                    <Calculator className="h-3.5 w-3.5 text-amber-400" />
                    Cotización Sugerida{descuentoUsado === undefined ? '' : ` (-${Math.round(descuentoUsado * 100)}%)`}
                  </span>
                  <span className="inline-flex items-center gap-1 text-[10px] text-amber-300 bg-amber-950/60 px-1.5 py-0.5 rounded border border-amber-700/50">
                    <Lock className="h-2.5 w-2.5 text-amber-400" /> {descuentoUsado === undefined
                      ? 'Elegí el año para calcular'
                      : `Año ${anoUsado} · Infoauto × ${(1 - descuentoUsado).toFixed(2)}`}
                  </span>
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-amber-400">
                    $
                  </span>
                  <input
                    type="text"
                    id="input-cotizacion-sugerida"
                    value={formatNumberWithThousands(cotizacionSugerida)}
                    readOnly
                    disabled
                    placeholder={descuentoUsado === undefined ? 'Ingresá el año del usado' : `Infoauto - ${Math.round(descuentoUsado * 100)}%`}
                    className="w-full rounded-xl border border-amber-500/40 bg-slate-950/70 pl-7 pr-3 py-2.5 text-sm font-mono font-bold text-amber-300 cursor-not-allowed select-none"
                  />
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
                  <span>{descuentoUsado === undefined
                    ? `2016 o anterior: -${Math.round(usadoPricing.descuentoHastaCorte * 100)}% · 2017 o posterior: -${Math.round(usadoPricing.descuentoDesdeCorte * 100)}%`
                    : `${Math.round((1 - descuentoUsado) * 100)}% de Infoauto`}</span>
                  {typeof cotizacionSugerida === 'number' && cotizacionSugerida > 0 && (
                    <button
                      type="button"
                      onClick={() => setValorToma(cotizacionSugerida)}
                      className="text-amber-400 hover:text-amber-300 underline font-medium text-[10px]"
                    >
                      Copiar a Valor Toma
                    </button>
                  )}
                </div>
              </div>

              {/* 14. Valor Toma */}
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center justify-between">
                  <span>14. Valor Toma Concesionario *</span>
                  {typeof valorInfoauto === 'number' &&
                    typeof valorToma === 'number' &&
                    valorInfoauto > 0 &&
                    valorToma > 0 && (
                      <span className="text-[10px] text-slate-300">
                        Dif: {formatCurrency(valorInfoauto - valorToma)}
                      </span>
                    )}
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-emerald-400">
                    $
                  </span>
                  <input
                    type="text"
                    id="input-valor-toma"
                    value={formatNumberWithThousands(valorToma)}
                    onChange={(e) => {
                      const num = parseCurrencyInput(e.target.value);
                      setValorToma(num > 0 ? num : '');
                    }}
                    placeholder="0"
                    className="w-full rounded-xl border border-slate-700 bg-slate-800 pl-7 pr-3 py-2.5 text-sm font-mono text-emerald-300 placeholder-slate-500 focus:border-amber-400 focus:outline-none focus:ring-1 focus:ring-amber-400 transition"
                    required={entregaUsado === 'Sí'}
                  />
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  Monto final acordado de toma.
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-2 rounded-xl bg-slate-800/40 p-3 text-center border border-dashed border-slate-800">
            <span className="text-xs text-slate-400">
              Operación directa sin auto usado. Los campos de peritaje están ocultos y no son requeridos.
            </span>
          </div>
        )}
      </div>

      {/* SECCIÓN 4: ASIGNACIÓN COMERCIAL Y ORIGEN */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 sm:p-5 shadow-sm">
        <div className="flex items-center gap-2 mb-4">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-teal-500/15 text-teal-400">
            <Users className="h-4 w-4" />
          </div>
          <h2 className="text-sm font-bold tracking-wide text-white uppercase">
            4. Equipo, Vendedor y Origen del Dato
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {/* 15. Equipo de Venta (Supervisor) */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              15. Equipo de Venta (Supervisor) *
            </label>
            <select
              id="select-equipo-venta"
              value={equipoVenta}
              disabled={fixedTeamId !== undefined}
              onChange={handleEquipoChange}
              className={`w-full rounded-xl border px-3.5 py-2.5 text-sm focus:outline-none focus:ring-1 transition ${
                !equipoVenta
                  ? 'border-slate-700 bg-slate-800/90 text-slate-400'
                  : 'border-emerald-500/60 bg-slate-800 text-white font-medium focus:ring-emerald-500'
              }`}
              required
            >
              <option value="">-- Seleccionar Equipo --</option>
              {referenceData.equiposDeVenta.map((eq) => (
                <option key={eq.id} value={eq.id} className="bg-slate-900 text-white">
                  {eq.supervisor}
                </option>
              ))}
            </select>
          </div>

          {/* 16. Apellido y Nombre Vendedor (Dependiente de Equipo) */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center justify-between">
              <span>16. Apellido y Nombre Vendedor *</span>
              {equipoVenta && (
                <span className="text-[10px] text-emerald-400 font-normal">
                  {availableVendedores.length} vendedores
                </span>
              )}
            </label>
            <select
              id="select-vendedor"
              value={availableVendedores.some(item => item.id === vendedor) ? vendedor : ''}
              disabled={!equipoVenta}
              onChange={(e) => {
                setVendedor(e.target.value);
                markTouched('vendedor');
              }}
              className={`w-full rounded-xl border px-3.5 py-2.5 text-sm focus:outline-none focus:ring-1 transition ${
                !equipoVenta
                  ? 'border-slate-800 bg-slate-900/50 text-slate-600 cursor-not-allowed'
                  : !vendedor
                  ? 'border-slate-700 bg-slate-800/90 text-slate-400'
                  : 'border-emerald-500/60 bg-slate-800 text-white font-medium focus:ring-emerald-500'
              }`}
              required
            >
              <option value="">
                {!equipoVenta ? 'Primero elija Equipo' : '-- Seleccionar Vendedor --'}
              </option>
              {availableVendedores.map((v) => (
                <option key={v.id} value={v.id} className="bg-slate-900 text-white">
                  {v.name}
                </option>
              ))}
            </select>
          </div>

          {/* 17. Origen del Dato (Cargado desde Origen_datos / AGP) */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center gap-1.5">
              <Compass className="h-3.5 w-3.5 text-slate-400" />
              17. Origen del Dato (AGP) *
            </label>
            <select
              id="select-origen-dato"
              value={origenDato}
              onChange={(e) => {
                setOrigenDato(e.target.value);
                markTouched('origenDato');
              }}
              className={`w-full rounded-xl border px-3.5 py-2.5 text-sm focus:outline-none focus:ring-1 transition ${
                !origenDato
                  ? 'border-slate-700 bg-slate-800/90 text-slate-400'
                  : 'border-emerald-500/60 bg-slate-800 text-white font-medium focus:ring-emerald-500'
              }`}
              required
            >
              <option value="">-- Seleccionar Origen --</option>
              {referenceData.origenesDatos.map((o) => (
                <option key={o} value={o} className="bg-slate-900 text-white">
                  {o}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* BARRA INFERIOR DE ENVÍO CON VALIDACIÓN EN TIEMPO REAL */}
      <div className="sticky bottom-4 z-20 rounded-2xl border border-slate-700/80 bg-slate-900/95 p-4 shadow-xl backdrop-blur-md">
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="w-full sm:w-auto text-left">
            {isFormValid ? (
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
                  <Check className="h-3.5 w-3.5" />
                </span>
                <span>Todos los campos obligatorios están validados correctamente</span>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-xs text-amber-300">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-amber-500/20 text-amber-400 font-bold text-[11px]">
                  !
                </span>
                <span>
                  Faltan {validationErrors.length} campo(s):{' '}
                  <span className="font-medium text-slate-300">
                    {validationErrors.slice(0, 3).join(', ')}
                    {validationErrors.length > 3 ? '...' : ''}
                  </span>
                </span>
              </div>
            )}
            {montoCobrado !== '' && typeof montoCobrado === 'number' && montoCobrado > 0 && (
              <p className="text-xs text-slate-400 mt-0.5">
                Total a Registrar: <strong className="text-white font-mono">{formatCurrency(montoCobrado)}</strong>
                {' '}&bull; Condición:{' '}
                <strong className={senaOCompleta === 'Completa' ? 'text-emerald-300' : senaOCompleta === 'Descuento Aprobado' ? 'text-amber-300' : 'text-blue-300'}>
                  {senaOCompleta}
                </strong>
                {senaOCompleta === 'Descuento Aprobado' && autorizoDescuento && (
                  <span className="text-slate-300 text-[11px]">
                    {' '}(Aut: {autorizoDescuento === 'Otro' ? otroAutorizador || 'Otro' : autorizoDescuento})
                  </span>
                )}
              </p>
            )}
          </div>

          <button
            type="submit"
            id="btn-enviar-venta"
            disabled={!onSubmit || !isFormValid || isSubmitting}
            className={`w-full sm:w-auto flex items-center justify-center gap-2 rounded-xl px-8 py-3.5 text-sm font-bold shadow-lg transition active:scale-95 ${
              !isFormValid || isSubmitting
                ? 'bg-slate-800 text-slate-500 border border-slate-700/60 cursor-not-allowed'
                : 'bg-gradient-to-r from-emerald-600 to-teal-600 text-white hover:from-emerald-500 hover:to-teal-500 shadow-emerald-900/30'
            }`}
          >
            {isSubmitting ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin" />
                <span>Registrando Venta...</span>
              </>
            ) : (
              <>
                <Send className="h-4 w-4" />
                <span>Registrar Venta</span>
              </>
            )}
          </button>
        </div>
      </div>
    </form>
  );
};
