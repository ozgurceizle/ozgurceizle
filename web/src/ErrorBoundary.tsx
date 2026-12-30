import {Component} from 'react';
import type {ReactNode} from 'react';
import {Button} from '@astryxdesign/core/Button';
import {Center} from '@astryxdesign/core/Center';
import {EmptyState} from '@astryxdesign/core/EmptyState';

import {logError} from './errorLog';
import {hideSplash} from './splash';

interface Props {
  children: ReactNode;
  /** Değişince yeniden denenir (başka bir bölüme geçmek gibi). */
  resetKey?: unknown;
  /** Verilirse yerine bir şey çizilmez; kapatma ve haber verme çağırana kalır. */
  onError?: () => void;
  /** Bütün uygulamayı saran sınır: düğme uygulamayı baştan yükler. */
  isWhole?: boolean;
}

/** Bir ekranın çizim hatası yalnız o ekranı düşürür; React sınır bulamazsa bütün uygulamayı kaldırır. */
export class ErrorBoundary extends Component<Props, {hasFailed: boolean}> {
  state = {hasFailed: false};

  static getDerivedStateFromError() {
    return {hasFailed: true};
  }

  componentDidCatch(error: unknown) {
    logError('error', error instanceof Error ? error.message : String(error), 'ekran çizilemedi');
    // Açılış logosu sayfayı gizler; hata onun arkasında kalmasın.
    hideSplash();
    this.props.onError?.();
  }

  componentDidUpdate(previous: Props) {
    if (this.state.hasFailed && previous.resetKey !== this.props.resetKey) this.setState({hasFailed: false});
  }

  render() {
    if (!this.state.hasFailed) return this.props.children;
    if (this.props.onError) return null;
    const {isWhole} = this.props;
    return (
      <Center minHeight={isWhole ? '100dvh' : '50dvh'} padding={4}>
        <EmptyState
          title="Bu ekran açılamadı"
          description="Beklenmeyen bir hata oldu. İzleme geçmişin ve listelerin yerinde duruyor."
          actions={
            <Button label={isWhole ? 'Yeniden başlat' : 'Tekrar dene'}
              onClick={() => (isWhole ? window.location.reload() : this.setState({hasFailed: false}))} />
          }
        />
      </Center>
    );
  }
}
