import PDFDocument from 'pdfkit';
import type { AssessmentReport } from '../src/types/kneesense.ts';

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function generateAssessmentPdfBuffer(report: AssessmentReport): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 48,
      info: {
        Title: `KneeSense Assessment Report - ${report.participantCode}`,
        Author: 'KneeSense Clinical Movement System',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const navy = '#0B1E38';
    const medicalBlue = '#1D4ED8';
    const slate = '#475569';
    const lightBorder = '#E2E8F0';
    const surfaceBg = '#F8FAFC';

    // Top Header Band
    doc.rect(0, 0, doc.page.width, 96).fill(navy);
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(20)
      .text('KneeSense', 48, 28);
    doc
      .fillColor('#CBD5E1')
      .font('Helvetica')
      .fontSize(11)
      .text('Your KneeSense Assessment Report', 48, 54);
    doc
      .fillColor('#94A3B8')
      .fontSize(9)
      .text(
        `Generated ${formatDateTime(report.completedAt || report.startedAt)}`,
        doc.page.width - 248,
        36,
        { width: 200, align: 'right' }
      );

    let y = 116;

    // Session Metadata Card
    doc
      .roundedRect(48, y, doc.page.width - 96, 74, 6)
      .fillAndStroke(surfaceBg, lightBorder);

    const colWidth = (doc.page.width - 120) / 3;
    const drawMeta = (label: string, value: string, colIdx: number) => {
      const x = 62 + colIdx * colWidth;
      doc.fillColor(slate).font('Helvetica').fontSize(8.5).text(label, x, y + 14);
      doc
        .fillColor(navy)
        .font('Helvetica-Bold')
        .fontSize(10.5)
        .text(value, x, y + 29, { width: colWidth - 12 });
    };

    drawMeta('Participant Code', report.participantCode, 0);
    drawMeta('Assessment Protocol', report.protocolTitle, 1);
    drawMeta(
      'Assessment Date',
      formatDateTime(report.completedAt || report.startedAt),
      2
    );

    y += 92;

    if (report.dataSource !== 'EXTERNAL_SENSOR_STREAM') {
      const sourceWarning =
        report.dataSource === 'SIMULATED_DEMO_DATA'
          ? 'DEMO DATA ONLY: Vishwa did not receive external sensor frames for this session and used its built-in simulated stream. These values are not participant measurements and must not be used for patient interpretation.'
          : 'UNVERIFIED DATA SOURCE: The acquisition source for this session is not recorded. Treat all values as unverified and do not use them for patient interpretation.';
      doc
        .roundedRect(48, y, doc.page.width - 96, 52, 6)
        .fillAndStroke('#FFFBEB', '#FDE68A');
      doc
        .fillColor('#92400E')
        .font('Helvetica-Bold')
        .fontSize(9)
        .text(sourceWarning, 60, y + 9, { width: doc.page.width - 120 });
      y += 64;
    }

    // Summary Section
    doc.fillColor(navy).font('Helvetica-Bold').fontSize(13).text('Assessment Summary', 48, y);
    y += 18;
    doc
      .fillColor(slate)
      .font('Helvetica')
      .fontSize(10)
      .text(
        report.status === 'completed'
          ? 'Your assessment is complete. Summary of calculated measurements:'
          : 'Your assessment recording is complete. Some measurements could not be reliably calculated.',
        48,
        y
      );
    y += 20;

    const summaryItems = [
      { label: 'Calculated', value: String(report.summary.calculatedCount) },
      { label: 'Within Range', value: String(report.summary.withinRangeCount) },
      { label: 'Below Range', value: String(report.summary.belowRangeCount) },
      { label: 'Above Range', value: String(report.summary.aboveRangeCount) },
      { label: 'Unavailable', value: String(report.summary.unavailableCount) },
    ];

    const boxW = (doc.page.width - 96 - 32) / 5;
    summaryItems.forEach((item, idx) => {
      const x = 48 + idx * (boxW + 8);
      doc.roundedRect(x, y, boxW, 48, 5).fillAndStroke('#FFFFFF', lightBorder);
      doc
        .fillColor(navy)
        .font('Helvetica-Bold')
        .fontSize(15)
        .text(item.value, x, y + 8, { width: boxW, align: 'center' });
      doc
        .fillColor(slate)
        .font('Helvetica')
        .fontSize(8)
        .text(item.label, x, y + 29, { width: boxW, align: 'center' });
    });

    y += 66;

    // Measurements Section
    doc.fillColor(navy).font('Helvetica-Bold').fontSize(13).text('Movement Measurements', 48, y);
    y += 20;

    const pageBottomLimit = doc.page.height - 96;

    for (const m of report.measurements) {
      if (y + 76 > pageBottomLimit) {
        doc.addPage();
        y = 48;
      }

      const cardHeight = 68;
      doc
        .roundedRect(48, y, doc.page.width - 96, cardHeight, 6)
        .fillAndStroke('#FFFFFF', lightBorder);

      // Left column: name + measured value
      doc
        .fillColor(navy)
        .font('Helvetica-Bold')
        .fontSize(10.5)
        .text(m.measurementName, 62, y + 10, { width: 250 });

      const valueText =
        m.measuredValue !== null ? `${m.measuredValue} ${m.unit}` : 'Unavailable';
      doc
        .fillColor(medicalBlue)
        .font('Helvetica-Bold')
        .fontSize(13)
        .text(valueText, 62, y + 27);

      // Middle: Reference range + explanation
      const rangeText =
        m.approvedForPatient && m.lowerLimit !== null && m.upperLimit !== null
          ? `Reference range: ${m.lowerLimit} - ${m.upperLimit} ${m.unit}`
          : 'Reference range not established.';

      doc
        .fillColor(slate)
        .font('Helvetica')
        .fontSize(9)
        .text(rangeText, 240, y + 12, { width: 210 });
      doc
        .fillColor('#334155')
        .font('Helvetica')
        .fontSize(8.5)
        .text(m.explanation, 240, y + 28, { width: 210 });
      if (m.referenceSource) {
        doc
          .fillColor('#64748B')
          .font('Helvetica')
          .fontSize(7)
          .text(`Source: ${m.referenceSource} (v${m.referenceVersion || '1.0'})`, 240, y + 48, {
            width: 225,
          });
      }

      // Right: Explicit classification label
      const statusColors: Record<string, { bg: string; fg: string }> = {
        NORMAL: { bg: '#EFF6FF', fg: '#1E40AF' },
        LOW: { bg: '#FFFBEB', fg: '#B45309' },
        HIGH: { bg: '#FFFBEB', fg: '#B45309' },
        UNAVAILABLE: { bg: '#F1F5F9', fg: '#475569' },
      };
      const palette = statusColors[m.classification] || statusColors.UNAVAILABLE;

      doc
        .roundedRect(doc.page.width - 134, y + 18, 74, 24, 4)
        .fill(palette.bg);
      doc
        .fillColor(palette.fg)
        .font('Helvetica-Bold')
        .fontSize(9)
        .text(m.classification, doc.page.width - 134, y + 26, {
          width: 74,
          align: 'center',
        });

      y += cardHeight + 8;
    }

    // Reference-range comparison chart (only metrics with valid data and approved ranges).
    const chartableMeasurements = report.measurements.filter(
      (m) =>
        m.qualityValid &&
        m.measuredValue !== null &&
        m.approvedForPatient &&
        m.lowerLimit !== null &&
        m.upperLimit !== null &&
        m.upperLimit > m.lowerLimit
    );

    if (chartableMeasurements.length > 0) {
      if (y + 64 > doc.page.height - 48) {
        doc.addPage();
        y = 48;
      }
      y += 8;
      doc.fillColor(navy).font('Helvetica-Bold').fontSize(13).text('Measurement Reference Chart', 48, y);
      y += 18;
      doc
        .fillColor(slate)
        .font('Helvetica')
        .fontSize(8)
        .text('Blue band = approved movement reference interval. Marker = measured value. This is not an OA score.', 48, y);
      y += 18;

      for (const m of chartableMeasurements) {
        if (y + 48 > doc.page.height - 48) {
          doc.addPage();
          y = 48;
        }

        const value = m.measuredValue as number;
        const lower = m.lowerLimit as number;
        const upper = m.upperLimit as number;
        const padding = Math.max((upper - lower) * 0.18, 0.01);
        const minScale = Math.min(lower, value) - padding;
        const maxScale = Math.max(upper, value) + padding;
        const span = Math.max(maxScale - minScale, 0.001);
        const chartX = 238;
        const chartW = 255;
        const xLower = chartX + ((lower - minScale) / span) * chartW;
        const xUpper = chartX + ((upper - minScale) / span) * chartW;
        const xValue = chartX + ((value - minScale) / span) * chartW;
        const markerColor = m.classification === 'NORMAL' ? '#0F766E' : '#B45309';

        doc.fillColor(navy).font('Helvetica-Bold').fontSize(8.5).text(m.measurementName, 48, y, { width: 180 });
        doc.fillColor(slate).font('Helvetica').fontSize(8).text(`${value} ${m.unit}`, 48, y + 15);
        doc
          .moveTo(xLower, y + 18)
          .lineTo(xUpper, y + 18)
          .lineWidth(8)
          .strokeColor('#BFDBFE')
          .stroke();
        doc
          .moveTo(xValue, y + 8)
          .lineTo(xValue, y + 28)
          .lineWidth(2)
          .strokeColor(markerColor)
          .stroke();
        doc
          .fillColor(slate)
          .font('Helvetica')
          .fontSize(7)
          .text(`${lower}`, chartX, y + 29, { width: 65 });
        doc
          .fillColor(slate)
          .font('Helvetica')
          .fontSize(7)
          .text(`${upper} ${m.unit}`, chartX + chartW - 70, y + 29, { width: 70, align: 'right' });
        y += 46;
      }
    }

    // GPT-assisted narrative: generated from de-identified, already-calculated measurements.
    if (report.aiReport) {
      const ai = report.aiReport;
      const contentWidth = doc.page.width - 96;
      const ensureAiSpace = (height: number) => {
        if (y + height > doc.page.height - 48) {
          doc.addPage();
          y = 48;
        }
      };
      const writeAiText = (text: string, fontSize = 9, bold = false) => {
        const font = bold ? 'Helvetica-Bold' : 'Helvetica';
        doc.font(font).fontSize(fontSize);
        const height = doc.heightOfString(text, { width: contentWidth });
        ensureAiSpace(height + 10);
        doc
          .fillColor(bold ? navy : slate)
          .font(font)
          .fontSize(fontSize)
          .text(text, 48, y, { width: contentWidth });
        y += height + 7;
      };
      const writeAiList = (items: string[]) => {
        for (const item of items) writeAiText(`- ${item}`, 8.5, false);
      };

      ensureAiSpace(72);
      y += 8;
      doc.fillColor(navy).font('Helvetica-Bold').fontSize(13).text('GPT Research Summary', 48, y);
      y += 20;
      writeAiText(ai.headline, 10, true);
      writeAiText(ai.plainLanguageSummary);
      writeAiText('Movement findings', 9.5, true);
      writeAiList(ai.movementFindings);
      writeAiText('Data-quality interpretation', 9.5, true);
      writeAiText(ai.dataQualityInterpretation);
      writeAiText('Research context', 9.5, true);
      writeAiText(ai.researchContext);
      writeAiText('Expected research outcome (not a clinical prediction)', 9.5, true);
      writeAiText(ai.expectedResearchOutcome);
      writeAiText('Expected follow-up', 9.5, true);
      writeAiList(ai.expectedFollowUp);
      writeAiText('Limitations', 9.5, true);
      writeAiList(ai.limitations);

      ensureAiSpace(60);
      doc
        .roundedRect(48, y, contentWidth, 50, 6)
        .fillAndStroke('#FFFBEB', '#FDE68A');
      doc.fillColor('#92400E').font('Helvetica-Bold').fontSize(9).text('OA status: NOT DETERMINED', 60, y + 9);
      doc
        .fillColor('#78350F')
        .font('Helvetica')
        .fontSize(8.5)
        .text(ai.oaStatusExplanation, 60, y + 23, { width: contentWidth - 24 });
      y += 62;
      writeAiText(
        `AI model: ${ai.model} | Generated: ${formatDateTime(ai.generatedAt)} | AI narrative is research support and is not a medical diagnosis.`,
        7.5,
        false
      );
    }

    // Data Quality Notes
    if (y + 120 > doc.page.height - 48) {
      doc.addPage();
      y = 48;
    }

    y += 8;
    doc.fillColor(navy).font('Helvetica-Bold').fontSize(11.5).text('Data-Quality Notes', 48, y);
    y += 16;

    doc
      .fillColor(slate)
      .font('Helvetica')
      .fontSize(9)
      .text(
        `Calibration Verified: ${report.calibrationValid ? 'Yes' : 'No'}   |   ` +
          `Recording Duration: ${report.dataQuality.durationSec.toFixed(1)} s   |   ` +
          `Valid Gait Cycles: ${report.dataQuality.detectedStrides}   |   ` +
          `Packet Loss: ${report.dataQuality.packetLossPct.toFixed(1)}%   |   ` +
          `Timestamp Sync Offset: ${report.dataQuality.syncOffsetMs.toFixed(1)} ms`,
        48,
        y,
        { width: doc.page.width - 96 }
      );
    y += 22;

    for (const note of report.dataQuality.notes) {
      doc
        .fillColor('#334155')
        .font('Helvetica')
        .fontSize(8.5)
        .text(`- ${note}`, 54, y, { width: doc.page.width - 108 });
      y += 14;
    }

    // Disclaimer Box
    y += 12;
    if (y + 62 > doc.page.height - 36) {
      doc.addPage();
      y = 48;
    }
    doc
      .roundedRect(48, y, doc.page.width - 96, 54, 6)
      .fillAndStroke('#F8FAFC', '#CBD5E1');
    doc
      .fillColor(navy)
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .text('Important Notice', 60, y + 10);
    doc
      .fillColor(slate)
      .font('Helvetica')
      .fontSize(8.5)
      .text(report.disclaimer, 60, y + 23, { width: doc.page.width - 120 });

    doc.end();
  });
}
