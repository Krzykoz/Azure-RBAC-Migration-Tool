import { analyzeRequest, type AnalysisRequest } from '../../core/analysis/engine';
import type { MigrationAnalysis } from '../../core/types';

export type AnalysisMessage = { result: MigrationAnalysis } | { error: string } | { done: true };

const send = (message: AnalysisMessage) => self.postMessage(message);

self.onmessage = ({ data }: MessageEvent<AnalysisRequest>) => {
  try {
    for (const result of analyzeRequest(data)) send({ result });
    send({ done: true });
  } catch (error) {
    send({ error: error instanceof Error ? error.message : 'Analysis failed.' });
  }
};
