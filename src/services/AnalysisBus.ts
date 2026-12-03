type AnalysisHandler = (analysisFrame: any) => void;

export class AnalysisBus {
  private static instance: AnalysisBus;
  private observers: Set<AnalysisHandler> = new Set();

  private constructor() {}

  static getInstance(): AnalysisBus {
    if (!AnalysisBus.instance) {
      AnalysisBus.instance = new AnalysisBus();
    }
    return AnalysisBus.instance;
  }

  subscribe(observer: AnalysisHandler): void {
    this.observers.add(observer);
  }

  unsubscribe(observer: AnalysisHandler): void {
    this.observers.delete(observer);
  }

  // Emitted by the DSP graph's analysis node on every processing block
  dispatchFrame(frame: any): void {
    this.observers.forEach((observer) => {
      try {
        observer(frame);
      } catch (error) {
        console.error('Error in AnalysisBus observer:', error);
      }
    });
  }
}

export const globalAnalysisBus = AnalysisBus.getInstance();
