/** Voucher da automarcação como imagem, para o hóspede guardar no celular. */
export async function imagemVoucher(mesa: number, linhas: [string, string][], acesso = ''): Promise<Blob> {
  const largura = 1080;
  const fimLinhas = 620 + linhas.length * 100;
  const altura = fimLinhas + (acesso ? 210 : 0);
  const tela = document.createElement('canvas');
  tela.width = largura;
  tela.height = altura;
  const ctx = tela.getContext('2d')!;
  const fonte = (peso: number, px: number) => (ctx.font = `${peso} ${px}px Figtree, system-ui, sans-serif`);
  const margem = 80;

  ctx.fillStyle = '#0a4f5e';
  ctx.fillRect(0, 0, largura, altura);
  ctx.fillStyle = '#fff';
  fonte(700, 52);
  ctx.fillText('Voucher da sua mesa', margem, 130);
  fonte(400, 44);
  ctx.fillText('Mesa', margem, 235);
  fonte(800, 260);
  ctx.fillText(String(mesa), margem - 8, 450);
  ctx.strokeStyle = '#ffffff60';
  ctx.lineWidth = 5;
  ctx.setLineDash([18, 14]);
  ctx.beginPath();
  ctx.moveTo(margem, 510);
  ctx.lineTo(largura - margem, 510);
  ctx.stroke();

  linhas.forEach(([rotulo, valor], i) => {
    const y = 600 + i * 100;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#cfe6e8';
    fonte(400, 42);
    ctx.fillText(rotulo, margem, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#fff';
    fonte(700, 42);
    ctx.fillText(valor, largura - margem, y, 640);
  });

  if (acesso) {
    ctx.fillStyle = '#ffffff1f';
    ctx.beginPath();
    ctx.roundRect(margem - 20, fimLinhas - 40, largura - 2 * margem + 40, 180, 30);
    ctx.fill();
    ctx.textAlign = 'left';
    ctx.fillStyle = '#cfe6e8';
    fonte(400, 42);
    ctx.fillText('Instruções de acesso', margem + 20, fimLinhas + 30);
    ctx.fillStyle = '#fff';
    fonte(700, 50);
    ctx.fillText(acesso, margem + 20, fimLinhas + 100, largura - 2 * margem - 40);
  }

  return new Promise((ok, falha) => tela.toBlob((b) => (b ? ok(b) : falha(new Error('imagem vazia'))), 'image/png'));
}

/** No iPhone um download vai para a pasta Arquivos; o compartilhar oferece "Salvar Imagem" nas Fotos. */
export async function salvarImagem(imagem: Blob, nome: string): Promise<void> {
  const arquivo = new File([imagem], nome, { type: imagem.type });
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  if (ios && navigator.canShare?.({ files: [arquivo] })) {
    try {
      await navigator.share({ files: [arquivo] });
      return;
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return; // o hóspede fechou o menu
    }
  }
  const url = URL.createObjectURL(imagem);
  const link = document.createElement('a');
  link.href = url;
  link.download = nome;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
