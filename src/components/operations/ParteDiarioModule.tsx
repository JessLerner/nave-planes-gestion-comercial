import React from 'react';
import { useApp } from '../../context/AppContext';
import { ParteDiarioForm } from './ParteDiarioForm';
import type { ReferenceData } from './parteDiarioTypes';

export const ParteDiarioModule: React.FC = () => {
  const { currentUser, teams, sellers } = useApp();

  if (currentUser.role === 'gerente' || currentUser.role === 'direccion') {
    return <p className="text-sm text-slate-300">Consultá las ventas de tu alcance en OP Cantadas.</p>;
  }
  if (currentUser.role !== 'supervisor' && currentUser.role !== 'admin') return null;

  const isSupervisor = currentUser.role === 'supervisor';
  const eligibleTeams = teams.filter(team => !isSupervisor || (
    team.id === currentUser.team_id && team.supervisor_staff_id === currentUser.staff_member_id
  ));
  const referenceData: ReferenceData = {
    modelosYPrecios: [],
    origenesDatos: [],
    equiposDeVenta: eligibleTeams.map(team => ({
      supervisor: team.supervisor_name,
      vendedores: sellers.filter(seller => seller.active && seller.staff_member_id && seller.team_id === team.id)
        .map(seller => seller.name),
    })),
  };

  return (
    <section className="space-y-4" aria-label="Parte Diario">
      <p role="status" className="rounded-xl border border-amber-800 bg-amber-950/30 p-4 text-sm text-amber-100">
        Vista de revisión. La carga está deshabilitada hasta verificar el contrato de Google Sheets.
      </p>
      <fieldset disabled>
        <ParteDiarioForm
          key={isSupervisor ? eligibleTeams[0]?.id : 'admin'}
          referenceData={referenceData}
          initialValues={{ equipoVenta: isSupervisor ? eligibleTeams[0]?.supervisor_name : '' }}
          isSubmitting={false}
        />
      </fieldset>
    </section>
  );
};
