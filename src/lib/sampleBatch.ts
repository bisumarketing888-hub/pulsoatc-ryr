import type { GuideItem } from '../types/guiabot';
import guiaZoomCaracasUrl from '../assets/images/guia_zoom_caracas_1796143530638.jpg';
import guiaMrwValenciaUrl from '../assets/images/guia_mrw_valencia_1796143530598.jpg';
import guiaZoomMaracaiboUrl from '../assets/images/guia_zoom_maracaibo_1796143530293.jpg';
import guiaMrwBarquisimetoUrl from '../assets/images/guia_mrw_barquisimeto_1796143532461.jpg';

/**
 * Deterministic 4-guide sample batch using real generated Zoom and MRW label photographs.
 * Includes:
 * - 2 Green (ready) guides (Zoom Caracas + MRW Valencia)
 * - 1 Yellow (needs quick review: low OCR confidence on angled photo)
 * - 1 Red (blocked: intentionally pre-filled with sender blacklist phone 0412-5550000
 *   so the operator can inspect the zoomed label photo and correct it to 0412-9031542)
 */
export function buildSampleBatch(): GuideItem[] {
  const ts = Date.now();
  return [
    {
      id: `sample-${ts}-1`,
      fileName: 'guia_zoom_caracas.jpg',
      imageUrl: guiaZoomCaracasUrl,
      mimeType: 'image/jpeg',
      firstName: 'María Fernanda',
      lastName: 'González',
      phoneRaw: '0414-8821934',
      phoneNormalized: '+584148821934',
      courier: 'ZOOM',
      trackingNumber: '1048293751',
      destination: 'Caracas Chacao, Miranda',
      confidence: 0.98,
      manuallyVerified: false,
      selectedForDispatch: true,
      status: 'green',
      issues: [],
      waCheckStatus: 'unchecked',
      analysisState: 'done',
    },
    {
      id: `sample-${ts}-2`,
      fileName: 'guia_mrw_valencia.jpg',
      imageUrl: guiaMrwValenciaUrl,
      mimeType: 'image/jpeg',
      firstName: 'Carlos Eduardo',
      lastName: 'Mendoza',
      phoneRaw: '0424-3194820',
      phoneNormalized: '+584243194820',
      courier: 'MRW',
      trackingNumber: '09800045182937',
      destination: 'Valencia, Carabobo (0210)',
      confidence: 0.96,
      manuallyVerified: false,
      selectedForDispatch: true,
      status: 'green',
      issues: [],
      waCheckStatus: 'unchecked',
      analysisState: 'done',
    },
    {
      id: `sample-${ts}-3`,
      fileName: 'guia_zoom_maracaibo.jpg',
      imageUrl: guiaZoomMaracaiboUrl,
      mimeType: 'image/jpeg',
      firstName: 'Andreina Sofía',
      lastName: 'Quintero',
      phoneRaw: '0416-7742091',
      phoneNormalized: '+584167742091',
      courier: 'ZOOM',
      trackingNumber: '1093847265',
      destination: 'Maracaibo, Zulia',
      confidence: 0.78,
      manuallyVerified: false,
      selectedForDispatch: false,
      status: 'yellow',
      issues: ['Confianza de lectura OCR baja (78%)'],
      waCheckStatus: 'unchecked',
      analysisState: 'done',
    },
    {
      id: `sample-${ts}-4`,
      fileName: 'guia_mrw_barquisimeto.jpg',
      imageUrl: guiaMrwBarquisimetoUrl,
      mimeType: 'image/jpeg',
      firstName: 'José Luis',
      lastName: 'Rodríguez',
      phoneRaw: '0412-5550000',
      phoneNormalized: '+584125550000',
      courier: 'MRW',
      trackingNumber: '05200083741290',
      destination: 'Barquisimeto, Lara',
      confidence: 0.89,
      manuallyVerified: false,
      selectedForDispatch: false,
      status: 'red',
      issues: ['Teléfono coincide con la lista negra (remitente/tienda)'],
      waCheckStatus: 'unchecked',
      analysisState: 'done',
    },
  ];
}
