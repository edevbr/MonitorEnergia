# Como contribuir

Todo mundo pode contribuir. A contribuição mais útil é fazer o MonitorEnergia funcionar no seu PC e deixar isso pronto para quem tem um igual.

## As três regras

1. **Só adicione. Nunca remova o PC de outra pessoa.** Perfis e configurações que já existem continuam funcionando. Se o perfil de alguém não serve para você, crie outro.
2. **Teste no seu PC antes de enviar** e conte como testou.
3. **O código continua aberto e sem restrição de uso.** Não aceitamos mudança que feche código, troque a licença, exija conta, chave ou pagamento, limite quem pode usar, envie dados para fora do PC ou inclua binário sem código-fonte.

A verificação automática recusa o envio que remover um PC, tirar um sensor de um perfil ou deixar a regra dele mais restrita.

## Adicionar o seu PC

1. Baixe o `MonitorEnergia.exe` e abra o Prompt de Comando **como administrador** na pasta dele.
2. Gere o rascunho do perfil:

   ```bat
   MonitorEnergia.exe diagnostico meu-pc.json
   ```

   O comando lista todos os sensores, mostra a leitura atual e grava o rascunho.
3. Revise o arquivo:

   | Campo | O que colocar |
   | --- | --- |
   | `id` | Nome curto em minúsculas, igual ao nome do arquivo |
   | `nome`, `autor` | Nome do PC e o seu usuário do GitHub |
   | `quando` | Trechos do nome de `cpu`, `gpu`, `placa_mae` ou `modelo` que identificam o PC. Todos precisam bater |
   | `gpu` | Qual placa de vídeo medir, se houver mais de uma |
   | `sensores` | Nome dos sensores, na ordem de preferência, como apareceram no diagnóstico |
   | `base_w` | Consumo estimado do que não tem sensor. Um medidor de tomada ajuda: total na tomada menos processador e placa de vídeo |
   | `testado` | Versão do Windows, data e como você conferiu |

4. Teste sem compilar nada: copie o arquivo para `C:\ProgramData\MonitorEnergia\pcs`, reinicie o serviço **MonitorEnergia** e confira o painel parado e com o PC em uso.
5. Coloque o arquivo em `coletor/pcs`, acrescente a linha do seu PC na tabela do [README](README.md) e abra o pull request.

Não use Git? [Abra uma issue](https://github.com/edevbr/MonitorEnergia/issues/new/choose) e cole o resultado do diagnóstico. Outra pessoa pode montar o perfil, e você confirma o teste.

## Mudar o código

O Windows já traz o compilador do coletor. Para o painel e o servidor, use Node 24 ou mais novo. Não há dependências para instalar.

```powershell
powershell -ExecutionPolicy Bypass -File coletor/test.ps1
powershell -ExecutionPolicy Bypass -File coletor/build.ps1
node --test "servidor/tests/*.test.mjs" "ferramentas/*.test.mjs"
node ferramentas/validar-pcs.mjs --base origin/main
```

- O coletor roda o tempo todo no PC das pessoas. Se mexer na leitura, compare o custo antes e depois com `MonitorEnergia.exe diagnostico` e informe os números.
- O cálculo é um só, em `servidor/*.mjs`, usado pelo servidor e pelo painel local. Não duplique.
- Prefira resolver diferenças entre PCs no perfil, não com condições no código.
- Tarifa de outra distribuidora é bem-vinda, com a fonte oficial e um teste.
- Evite dependências novas. Se precisar, elas têm de ter código aberto e licença compatível com a AGPL-3.0.
- Não envie token, IP, nome de usuário nem leitura sua junto com o código.

Ao enviar, você concorda em publicar a contribuição sob a [AGPL-3.0](LICENSE). Os direitos continuam seus.

## Falha de segurança

Não abra issue pública. Use [Report a vulnerability](https://github.com/edevbr/MonitorEnergia/security/advisories/new).
