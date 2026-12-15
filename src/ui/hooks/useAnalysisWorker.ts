import { useEffect, useState } from 'react';
import { MigrationStatus, type MigrationAnalysis } from '../../core/types';
import { analyzeRequest, type AnalysisRequest } from '../../core/analysis/engine';
import type { AnalysisMessage } from './analysis.worker';

interface AnalysisState {
  request: AnalysisRequest | null;
  status: MigrationStatus;
  results: MigrationAnalysis[];
  error: string | null;
}

const idle: AnalysisState = { request: null, status: MigrationStatus.IDLE, results: [], error: null };

export const useAnalysisWorker = (request: AnalysisRequest | null): AnalysisState => {
  const [state, setState] = useState(idle);

  useEffect(() => {
    if (!request) {
      setState(idle);
      return;
    }

    let worker: Worker | undefined;
    let localRows: Generator<MigrationAnalysis> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let done = false;
    const pending: MigrationAnalysis[] = [];
    const results: MigrationAnalysis[] = [];

    const stop = () => {
      stopped = true;
      worker?.terminate();
      clearTimeout(timer);
    };
    const fail = (error: string) => {
      if (stopped) return;
      stop();
      setState({ request, status: MigrationStatus.ERROR, results: [], error });
    };

    // Show the first identity immediately, then yield between bursts of rows.
    // Animation frames can be suspended entirely in a hidden tab or frame.
    const publish = () => {
      if (stopped) return;
      timer = undefined;
      if (localRows) {
        try {
          const row = localRows.next();
          if (row.done) done = true;
          else results.push(row.value);
        } catch (error) {
          fail(error instanceof Error ? error.message : 'Analysis failed.');
          return;
        }
      } else {
        results.push(...pending.splice(0, 16));
      }
      const complete = done && pending.length === 0;
      setState({
        request, results: results.slice(), error: null,
        status: complete ? MigrationStatus.COMPLETE : MigrationStatus.ANALYZING,
      });
      if (complete) stop();
      else if (localRows || pending.length) timer = setTimeout(publish, 0);
    };

    // The page may still be usable offline even when the worker script cannot load.
    // Only retry startup failures, never a failed policy or a partially received plan.
    const runLocally = (reason: string) => {
      if (stopped || localRows) return;
      if (results.length) return fail(reason);
      console.warn('Analysis worker unavailable. Processing one policy at a time.', reason);
      worker?.terminate();
      localRows = analyzeRequest(request);
      timer = setTimeout(publish, 0);
    };

    try {
      worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
      worker.onerror = (event) => runLocally(event.message || 'Unable to load the analysis worker.');
      worker.onmessageerror = () => {
        if (!localRows) fail('Unable to read the analysis results.');
      };
      worker.onmessage = ({ data }: MessageEvent<AnalysisMessage>) => {
        if (stopped || localRows) return;
        if ('error' in data) return fail(data.error);
        if ('done' in data) done = true;
        else pending.push(data.result);
        if (!results.length || (done && !pending.length)) publish();
        else if (timer === undefined) timer = setTimeout(publish, 0);
      };
      worker.postMessage(request);
    } catch (error) {
      runLocally(error instanceof Error ? error.message : 'Unable to start the analysis worker.');
    }
    return stop;
  }, [request]);

  // A changed selection must never render the previous request's recommendations.
  if (!request) return idle;
  return state.request === request ? state : { ...idle, request, status: MigrationStatus.ANALYZING };
};
