import { defineEnum } from './define';

/** Unidade do serviço do catálogo e do item do orçamento (ESPEC-FASES-2-4, G.3.1). Só do webapp. */
const base = defineEnum(
  'ServiceUnit',
  {
    Diaria: 'diaria',
    MeiaDiaria: 'meia_diaria',
    Hora: 'hora',
    Peca: 'peca',
    FotoTratada: 'foto_tratada',
    VideoEditado: 'video_editado',
    Km: 'km',
    PacoteMensal: 'pacote_mensal',
    LicencaUso: 'licenca_uso',
    Outro: 'outro',
  },
  {
    diaria: 'Diária',
    meia_diaria: 'Meia-diária',
    hora: 'Hora',
    peca: 'Peça',
    foto_tratada: 'Foto tratada',
    video_editado: 'Vídeo editado',
    km: 'Km',
    pacote_mensal: 'Pacote mensal',
    licenca_uso: 'Licença de uso',
    outro: 'Outro',
  },
);
export type ServiceUnit = (typeof base.values)[number];

export const ServiceUnit = base;
