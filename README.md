# MonitorEnergia

Veja quanto o seu PC gasta de energia, segundo a segundo, em watts e em reais.

![Painel do MonitorEnergia com consumo ao vivo, custo do mês, gasto por programa e saúde da máquina](docs/painel.png)

O computador ligado o dia inteiro aparece na conta de luz, mas nunca separado do resto. O MonitorEnergia mostra o gasto enquanto ele acontece, aponta qual programa puxa mais e quanto foi embora com ninguém usando.

- Consumo ao vivo do processador, da placa de vídeo e do restante do PC
- Custo de hoje, do mês e projeção até o fim do mês
- Gasto por programa
- Horas ligado sem ninguém usar e quanto você economizaria suspendendo
- Memória, disco, placa de vídeo e rede
- Histórico por hora, com exportação em CSV

Seus dados ficam com você. Não há conta, nuvem nem telemetria.

## Instalar no seu PC (recomendado)

Precisa de Windows 10 ou 11 de 64 bits. Não precisa de servidor, Node nem Docker.

1. Baixe o `MonitorEnergia.exe` na [última versão](https://github.com/edevbr/MonitorEnergia/releases/latest).
2. Abra o arquivo. A opção **Neste computador** já vem marcada.
3. Se quiser ver em reais, informe o valor do kWh da sua conta. Clique em **Instalar**.

O painel abre em `http://localhost:8787/energia` e só responde para o próprio computador.

O executável não é assinado, então o Windows pode mostrar o aviso do SmartScreen. O SHA-256 de cada versão está na página de download, e você pode [compilar o seu](#compilar) em um comando.

### Quanto ele pesa

O executável é um arquivo só, de cerca de 2 MB. Quem faz as contas e os gráficos é o navegador, então com o painel fechado ele apenas lê os sensores. No PC de desenvolvimento (Ryzen 7 5800XT, 16 threads), a leitura ocupa menos de 2% de um núcleo e cerca de 70 MB de memória. Meça no seu com `MonitorEnergia.exe diagnostico`.

### Por que ele pede administrador e um driver

O Windows só entrega o consumo do processador a um serviço com acesso ao hardware. O instalador oferece o [PawnIO](https://pawnio.eu), driver assinado e de código aberto. Sem ele tudo funciona, menos a leitura do processador.

## Usar com um servidor na sua rede

Para ver o painel no celular ou manter o histórico em uma máquina que fica sempre ligada. Precisa de Docker.

```sh
git clone https://github.com/edevbr/MonitorEnergia
cd MonitorEnergia/servidor
docker compose up -d --build
docker compose logs
```

O log mostra o token. No PC, abra o `MonitorEnergia.exe`, marque **Em um servidor da minha rede** e informe o endereço, como `http://192.168.0.10:8787`, e o token. Tarifa e teto do mês ficam no arquivo `.env`, com o modelo em [.env.example](servidor/.env.example).

O painel do servidor não tem login. Use só na rede de casa e não abra a porta para a internet.

## Funciona no meu PC?

O perfil genérico atende a maioria dos PCs com sensores que o [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) reconhece. Se faltar alguma leitura, [adicione o seu PC](CONTRIBUTING.md): é um arquivo JSON, e o programa gera o rascunho.

| PC | Perfil |
| --- | --- |
| Qualquer PC com Windows | [generico](coletor/pcs/generico.json) |
| Ryzen 7 5800XT e GeForce RTX 5060 Ti | [ryzen-7-5800xt-rtx-5060-ti](coletor/pcs/ryzen-7-5800xt-rtx-5060-ti.json) |

## O que é medido e o que é estimado

- **Processador e placa de vídeo**: potência medida pelo próprio hardware.
- **Base**: placa-mãe, memórias, discos, ventoinhas e perdas da fonte não informam consumo. O valor é uma estimativa fixa do perfil, sempre identificada no painel.
- **Gasto por programa**: o consumo da hora dividido pelo uso de cada programa. É estimativa.
- Monitor, caixas de som e outros aparelhos ficam de fora.

## Comandos

```text
MonitorEnergia.exe                abre a janela de instalação e ajustes
MonitorEnergia.exe install        instala sem janela (administrador)
MonitorEnergia.exe uninstall      remove o programa e mantém as leituras
MonitorEnergia.exe status         mostra o estado do serviço
MonitorEnergia.exe diagnostico    lista os sensores e mede o custo da coleta
```

## Compilar

```powershell
powershell -ExecutionPolicy Bypass -File coletor/build.ps1
```

Usa o compilador que já vem no Windows. O resultado fica em `coletor/saida`.

| Pasta | O que tem |
| --- | --- |
| `coletor/src` | Serviço, sensores, instalador e painel local, em C# |
| `coletor/pcs` | Perfis de PC |
| `servidor` | Servidor opcional em Node, sem dependências, e o painel usado nos dois modos |
| `ferramentas` | Validador dos perfis |

## Próximo passo

A ideia é sair do PC e medir a casa toda: um disjuntor inteligente no quadro de energia, integrado por API, alimentando este mesmo painel. Ainda não existe. Se você já trabalhou com medidores desse tipo, [abra uma conversa](https://github.com/edevbr/MonitorEnergia/issues).

## Contribuir

O projeto é aberto a qualquer pessoa. Leia o [CONTRIBUTING.md](CONTRIBUTING.md). A regra principal: cada um adiciona o seu PC e ninguém remove o PC dos outros.

## Licença

[AGPL-3.0](LICENSE). Você pode usar, estudar, mudar e distribuir. Quem distribuir uma versão modificada, ou oferecer como serviço, precisa publicar o código dela sob a mesma licença. As bibliotecas de terceiros estão em [AVISOS.md](coletor/lib/AVISOS.md).
