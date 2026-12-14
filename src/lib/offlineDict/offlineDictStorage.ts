import { detectCsvFormat, parseOfflineDictEntries } from "./csvParser";
import { parseXdxfEntries } from "./xdxfParser";
import type {
  CommunityDictParseResult,
  CsvFormatConfig,
  OfflineCsvDictionaryRecord,
  XdxfCompressionFormat,
  XdxfParseResult,
} from "./offlineDictTypes";

const IDB_NAME = "hibi-offline-dictionaries-v1";
const IDB_STORE = "dictionaries";
const IDB_VERSION = 1;
const LS_FALLBACK_KEY = "hibi:offline-dicts:fallback:v1";

const DEFAULT_XDXF_PLACEHOLDER_FORMAT: CsvFormatConfig = {
  delimiterMode: ",",
  delimiter: ",",
  hasHeader: true,
  columns: {
    termCol: 0,
    definitionCol: 1,
    readingCol: 2,
    partOfSpeechCol: 3,
    exampleCol: 4,
    synonymsCol: 5,
    tagsCol: 6,
  },
};

export interface BuiltInSamplePack {
  id: string;
  name: string;
  fileName: string;
  description: string;
  sourceLang: string;
  targetLang: string;
  delimiterLabel: string;
  rawCsv: string;
}

export interface BuiltInXdxfSamplePack {
  id: string;
  name: string;
  fileName: string;
  description: string;
  sourceLang: string;
  targetLang: string;
  rawXdxf: string;
}

export const BUILTIN_OFFLINE_XDXF_PACKS: readonly BuiltInXdxfSamplePack[] = [
  {
    id: "builtin-xdxf-lexicon-en-pt",
    name: "Léxico Universal & Linguística (XDXF 0.34)",
    fileName: "hibi-lexicon-en-pt.xdxf",
    description:
      "Dicionário nativo XDXF v0.34 (Logical) com IPA, abreviações expandidas, variantes <opt> e exemplos bilíngues para consultas submilissegundo 100% offline.",
    sourceLang: "EN",
    targetLang: "PT-BR",
    rawXdxf: [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<xdxf lang_from="ENG" lang_to="POR" format="logical" revision="034">',
      "  <meta_info>",
      "    <title>Léxico Universal &amp; Linguística (XDXF 0.34)</title>",
      "    <full_title>Hibi Built-in XDXF 0.34 English–Portuguese Lexicon</full_title>",
      "    <description>Dicionário nativo XDXF v0.34 (Logical) com IPA, abreviações expandidas, variantes &lt;opt&gt; e exemplos bilíngues para consultas submilissegundo 100% offline.</description>",
      "    <abbreviations>",
      "      <abbr_def><abbr_k>n.</abbr_k><abbr_v>substantivo</abbr_v></abbr_def>",
      "      <abbr_def><abbr_k>v.</abbr_k><abbr_v>verbo</abbr_v></abbr_def>",
      "      <abbr_def><abbr_k>adj.</abbr_k><abbr_v>adjetivo</abbr_v></abbr_def>",
      "    </abbreviations>",
      "  </meta_info>",
      "  <lexicon>",
      "    <ar>",
      "      <k>colo<opt>u</opt>r</k>",
      "      <tr>/ˈkʌl.ər/</tr>",
      "      <gr><abbr>n.</abbr></gr>",
      "      <def>",
      "        <deftext>Propriedade visual produzida pela luz refletida ou emitida por um objeto; cor, matiz ou tonalidade.</deftext>",
      "        <ex><ex_orig>Warm colour palettes reduce eye strain during long reading sessions.</ex_orig><ex_tran>Paletas de cores quentes reduzem a fadiga visual em longas sessões de leitura.</ex_tran></ex>",
      "        <sr><kref>hue</kref> <kref>tint</kref> <kref>cor</kref></sr>",
      "        <categ>design</categ>",
      "        <etm>Latim color</etm>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>heuristic<opt>s</opt></k>",
      "      <tr>/hjʊəˈrɪs.tɪk/</tr>",
      "      <gr><abbr>n.</abbr></gr>",
      "      <def>",
      "        <deftext>Estratégia prática ou atalho analítico suficiente para resolver problemas complexos com rapidez sem garantia de otimalidade absoluta.</deftext>",
      "        <ex><ex_orig>The delimiter detector uses a fast scoring heuristic on the first 32 KB.</ex_orig><ex_tran>O detector de delimitadores usa uma heurística rápida de pontuação nos primeiros 32 KB.</ex_tran></ex>",
      "        <sr><kref>heuristica</kref> <kref>regra pratica</kref></sr>",
      "        <categ>algoritmos</categ>",
      "        <etm>Grego heuriskein (descobrir)</etm>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>lexicon</k>",
      "      <k>vocabulary</k>",
      "      <tr>/ˈlɛk.sɪ.kɒn/</tr>",
      "      <gr><abbr>n.</abbr></gr>",
      "      <def>",
      "        <deftext>Conjunto organizado de verbetes, morfemas e expressões de um idioma ou domínio especializado; dicionário estruturado.</deftext>",
      "        <ex><ex_orig>An XDXF lexicon indexes tens of thousands of headwords in memory.</ex_orig><ex_tran>Um léxico XDXF indexa dezenas de milhares de verbetes em memória.</ex_tran></ex>",
      "        <sr><kref>lexico</kref> <kref>glossario</kref></sr>",
      "        <categ>linguistica</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>polyglot</k>",
      "      <tr>/ˈpɒl.i.ɡlɒt/</tr>",
      "      <gr><abbr>n.</abbr></gr>",
      "      <def>",
      "        <deftext>Pessoa que domina ou utiliza vários idiomas; sistema ou documento escrito em múltiplas línguas.</deftext>",
      "        <ex><ex_orig>Hibi serves as a polyglot desktop companion with offline dictionaries.</ex_orig><ex_tran>Hibi atua como um assistente desktop poliglota com dicionários offline.</ex_tran></ex>",
      "        <sr><kref>poliglota</kref> <kref>multilingue</kref></sr>",
      "        <categ>idiomas</categ>",
      "        <ant>monolingual</ant>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>parse<opt>r</opt></k>",
      "      <tr>/pɑːrs/</tr>",
      "      <gr><abbr>v.</abbr></gr>",
      "      <def>",
      "        <deftext>Analisar sintaticamente uma sequência de texto ou bytes para extrair sua estrutura lógica em memória.</deftext>",
      "        <ex><ex_orig>A single-pass scanner can parse XDXF XML without building a DOM tree.</ex_orig><ex_tran>Um scanner de passagem única consegue analisar XML XDXF sem construir árvore DOM.</ex_tran></ex>",
      "        <sr><kref>analisar</kref> <kref>decodificar</kref></sr>",
      "        <categ>compiladores</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>immutable</k>",
      "      <tr>/ɪˈmjuː.tə.bəl/</tr>",
      "      <gr><abbr>adj.</abbr></gr>",
      "      <def>",
      "        <deftext>Que não pode ser alterado após a criação; em programação, estrutura de dados cujo estado permanece constante.</deftext>",
      "        <ex><ex_orig>Immutable snapshots avoid race conditions across UI renders.</ex_orig><ex_tran>Snapshots imutáveis evitam condições de corrida entre renderizações da interface.</ex_tran></ex>",
      "        <sr><kref>imutavel</kref> <kref>invariavel</kref></sr>",
      "        <categ>engenharia</categ>",
      "        <ant>mutable</ant>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>resilient</k>",
      "      <tr>/rɪˈzɪl.jənt/</tr>",
      "      <gr><abbr>adj.</abbr></gr>",
      "      <def>",
      "        <deftext>Capaz de recuperar-se rapidamente de falhas, sobrecargas ou interrupções mantendo operação degradada segura.</deftext>",
      "        <ex><ex_orig>Offline XDXF lookup keeps the translator resilient without internet access.</ex_orig><ex_tran>A consulta XDXF offline mantém o tradutor resiliente sem acesso à internet.</ex_tran></ex>",
      "        <sr><kref>resiliente</kref> <kref>robusto</kref></sr>",
      "        <categ>sistemas</categ>",
      "        <ant>fragile</ant>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>pragmatic</k>",
      "      <tr>/præɡˈmæt.ɪk/</tr>",
      "      <gr><abbr>adj.</abbr></gr>",
      "      <def>",
      "        <deftext>Orientado a resultados práticos e evidências reais em vez de abstrações puramente teóricas.</deftext>",
      "        <sr><kref>pragmatico</kref> <kref>pratico</kref></sr>",
      "        <categ>filosofia</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>mnemonic<opt>s</opt></k>",
      "      <tr>/nɪˈmɒn.ɪk/</tr>",
      "      <gr><abbr>n.</abbr></gr>",
      "      <def>",
      "        <deftext>Recurso associativo, sigla ou padrão verbal concebido para facilitar a memorização de vocabulário ou regras.</deftext>",
      "        <sr><kref>mnemonico</kref> <kref>auxilio de memoria</kref></sr>",
      "        <categ>aprendizado</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>idiom<opt>s</opt></k>",
      "      <tr>/ˈɪd.i.əm/</tr>",
      "      <gr><abbr>n.</abbr></gr>",
      "      <def>",
      "        <deftext>Expressão idiomática cujo significado figurado não resulta da tradução literal de cada palavra isolada.</deftext>",
      "        <ex><ex_orig>Good bilingual dictionaries annotate idioms with natural usage examples.</ex_orig><ex_tran>Bons dicionários bilíngues anotam expressões idiomáticas com exemplos naturais de uso.</ex_tran></ex>",
      "        <sr><kref>expressao idiomatica</kref> <kref>locucao</kref></sr>",
      "        <categ>linguistica</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>syntax</k>",
      "      <tr>/ˈsɪn.tæks/</tr>",
      "      <gr><abbr>n.</abbr></gr>",
      "      <def>",
      "        <deftext>Conjunto de regras que determinam a organização de palavras em frases ou de tokens em uma linguagem formal.</deftext>",
      "        <sr><kref>sintaxe</kref> <kref>gramatica</kref></sr>",
      "        <categ>linguistica</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>semantics</k>",
      "      <tr>/sɪˈmæn.tɪks/</tr>",
      "      <gr><abbr>n.</abbr></gr>",
      "      <def>",
      "        <deftext>Estudo do significado de palavras, frases e símbolos em contextos linguísticos ou computacionais.</deftext>",
      "        <sr><kref>semantica</kref> <kref>significado</kref></sr>",
      "        <categ>linguistica</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>cache</k>",
      "      <tr>/kæʃ/</tr>",
      "      <gr><abbr>n.</abbr></gr>",
      "      <def>",
      "        <deftext>Camada de armazenamento rápido em memória usada para responder consultas repetidas em frações de milissegundo.</deftext>",
      "        <sr><kref>memoria cache</kref> <kref>buffer</kref></sr>",
      "        <categ>performance</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>synchronous</k>",
      "      <tr>/ˈsɪŋ.krə.nəs/</tr>",
      "      <gr><abbr>adj.</abbr></gr>",
      "      <def>",
      "        <deftext>Que ocorre no mesmo instante ou em sequência imediata bloqueante, sem aguardar callbacks assíncronos.</deftext>",
      "        <sr><kref>sincrono</kref> <kref>imediato</kref></sr>",
      "        <categ>concorrencia</categ>",
      "        <ant>asynchronous</ant>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>食べる</k>",
      "      <k>たべる</k>",
      "      <tr>ta-be-ru</tr>",
      "      <gr><abbr>v.</abbr></gr>",
      "      <def>",
      "        <deftext>Comer, alimentar-se (verbo ichidan japonês — lema de 食べられなかった, 食べます, 食べていた).</deftext>",
      "        <ex><ex_orig>ラーメンを食べられなかった。</ex_orig><ex_tran>Não consegui comer lámen.</ex_tran></ex>",
      "        <categ>japones</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>書く</k>",
      "      <k>かく</k>",
      "      <tr>ka-ku</tr>",
      "      <gr><abbr>v.</abbr></gr>",
      "      <def>",
      "        <deftext>Escrever, redigir, compor ou desenhar (verbo godan japonês — lema de 書かなかった, 書かせられた, 書いて).</deftext>",
      "        <categ>japones</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>行く</k>",
      "      <k>いく</k>",
      "      <tr>i-ku</tr>",
      "      <gr><abbr>v.</abbr></gr>",
      "      <def>",
      "        <deftext>Ir, deslocar-se em direção a um destino (verbo godan especial japonês — lema de 行った, 行かなかった).</deftext>",
      "        <categ>japones</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>美しい</k>",
      "      <k>うつくしい</k>",
      "      <tr>u-tsu-ku-shi-i</tr>",
      "      <gr><abbr>adj.</abbr></gr>",
      "      <def>",
      "        <deftext>Belo, bonito, gracioso (adjetivo-i japonês — lema de 美しかった, 美しくない).</deftext>",
      "        <categ>japones</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>먹다</k>",
      "      <tr>meok-da</tr>",
      "      <gr><abbr>v.</abbr></gr>",
      "      <def>",
      "        <deftext>Comer, consumir alimento (verbo coreano — lema de 먹었습니다, 먹어요, 먹었다).</deftext>",
      "        <categ>coreano</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>가다</k>",
      "      <tr>ga-da</tr>",
      "      <gr><abbr>v.</abbr></gr>",
      "      <def>",
      "        <deftext>Ir, dirigir-se a algum lugar (verbo coreano — lema de 갔어요, 갑니다, 가고).</deftext>",
      "        <categ>coreano</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>예쁘다</k>",
      "      <tr>ye-ppeu-da</tr>",
      "      <gr><abbr>adj.</abbr></gr>",
      "      <def>",
      "        <deftext>Bonito, lindo, encantador (adjetivo coreano irregular em ㅡ — lema de 예뻤어, 예뻐요).</deftext>",
      "        <categ>coreano</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>correr</k>",
      "      <tr>/koˈʁeɾ/</tr>",
      "      <gr><abbr>v.</abbr></gr>",
      "      <def>",
      "        <deftext>Mover-se rapidamente com passadas aceleradas; fluir ou decorrer com rapidez (lema de correndo, correram, corria).</deftext>",
      "        <ex><ex_orig>Ele saiu correndo para alcançar o trem.</ex_orig><ex_tran>He ran out to catch the train.</ex_tran></ex>",
      "        <categ>portugues</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>fazer</k>",
      "      <tr>/faˈzeɾ/</tr>",
      "      <gr><abbr>v.</abbr></gr>",
      "      <def>",
      "        <deftext>Realizar, criar, executar ou produzir uma ação ou obra (lema de fazendo, fizeram, feito, fazê-lo).</deftext>",
      "        <categ>portugues</categ>",
      "      </def>",
      "    </ar>",
      "    <ar>",
      "      <k>run</k>",
      "      <tr>/rʌn/</tr>",
      "      <gr><abbr>v.</abbr></gr>",
      "      <def>",
      "        <deftext>Correr, deslocar-se velozmente; executar um programa ou processo (lema de running, ran, runs).</deftext>",
      "        <categ>ingles</categ>",
      "      </def>",
      "    </ar>",
      "  </lexicon>",
      "</xdxf>",
    ].join("\n"),
  },
];

export const BUILTIN_OFFLINE_CSV_PACKS: readonly BuiltInSamplePack[] = [
  {
    id: "builtin-cultural-jp-pt",
    name: "Expressões Culturais & Japonês (CSV ;)",
    fileName: "hibi-cultural-jp-pt.csv",
    description:
      "Verbetes culturais, literários e japoneses em CSV delimitado por ponto e vírgula (;), prontos para consulta 100% offline.",
    sourceLang: "JP / EN",
    targetLang: "PT-BR",
    delimiterLabel: "Ponto e vírgula (;)",
    rawCsv: [
      "termo;leitura;classe;definicao;exemplo;sinonimos;tags",
      "komorebi;ko-mo-re-bi (木漏れ日);substantivo;Luz do sol que atravessa suavemente as folhas das árvores, criando padrões móveis de claridade e sombra.;O parque estava silencioso sob o komorebi do fim de tarde.;luz filtrada | raios entre folhas;japones | natureza",
      "saudade;sau-da-de;substantivo;Sentimento melancólico e afetivo pela ausência de alguém, de um lugar ou de um tempo vivido.;Ele guardava uma saudade serena dos verões na casa dos avós.;nostalgia | anelo;portugues | emocao",
      "tsundoku;tsun-do-ku (積ん読);substantivo;Hábito de comprar ou acumular livros e deixá-los empilhados sem lê-los ainda.;Minha estante virou um monumento ao tsundoku técnico.;pilha de livros;japones | leitura",
      "wabi-sabi;wa-bi-sa-bi (侘寂);substantivo;Estética japonesa que encontra beleza na imperfeição, na impermanência e na simplicidade natural.;A cerâmica artesanal celebrava o wabi-sabi nas pequenas fissuras do esmalte.;beleza imperfeita | simplicidade;japones | estetica",
      'ikigai;i-ki-ga-i (生き甲斐);substantivo;"Razão de viver; ponto de equilíbrio entre o que se ama fazer, o que se faz bem e o que gera valor ao mundo.";Ensinar idiomas tornou-se seu verdadeiro ikigai.;proposito | sentido de vida;japones | filosofia',
      "kintsugi;kin-tsu-gi (金継ぎ);substantivo;Arte tradicional japonesa de reparar cerâmicas quebradas com laca misturada a pó de ouro, valorizando a história das marcas.;O vaso restaurado com kintsugi parecia ainda mais precioso.;reparo dourado;japones | arte",
      "yugen;yu-gen (幽玄);substantivo;Sensação profunda e misteriosa de admiração diante da sutileza do universo que ultrapassa palavras.;A neblina sobre o lago evocava um yugen silencioso.;profundidade sutil;japones | estetica",
      "shoganai;sho-ga-na-i (しょうがない);expressao;Expressão de aceitação serena diante de algo que não pode ser controlado ou mudado.;Choveu durante todo o passeio — shoganai, vamos tomar um café.;nao ha o que fazer | aceitacao;japones | cotidiano",
      "serendipity;ˌser.ənˈdɪp.ə.ti;substantivo;Descoberta feliz e inesperada feita por acaso enquanto se buscava outra coisa.;Encontrar aquele livro raro no sebo foi pura serendipity.;serendipidade | feliz acaso;ingles | literatura",
      'ubiquitous;juːˈbɪk.wɪ.təs;adjetivo;"Presente em todos os lugares ao mesmo tempo; onipresente no cotidiano moderno.";Os smartphones tornaram-se ubiquitous na vida urbana.;onipresente | ubíquo;ingles | academico',
      'ephemeral;ɪˈfem.ər.əl;adjetivo;"Algo que dura muito pouco tempo; passageiro, transitório.";A floração das cerejeiras é famosa por sua beleza ephemeral.;efemero | fugaz;ingles | literatura',
      'café;ka-fe;substantivo;"Bebida estimulante preparada a partir dos grãos torrados e moídos do cafeeiro; também designa o estabelecimento onde é servida.";Passamos no café da esquina antes da reunião.;expresso | cafezinho;portugues | cotidiano',
      "mono no aware;mo-no no a-wa-re (物の哀れ);substantivo;Empatia gentil e melancolia poética diante da transitoriedade das coisas belas.;O filme transmite mono no aware ao acompanhar a mudança das estações.;sensibilidade ao efemero;japones | literatura",
      'fernweh;fern-ve;substantivo;"Desejo intenso de viajar para lugares distantes e desconhecidos; o oposto de saudade de casa.";As fotos das montanhas despertaram nele um forte fernweh.;desejo de viajar | wanderlust;alemao | viagem',
      "hygge;hu-ga;substantivo;Sensação dinamarquesa de aconchego, conforto simples e bem-estar compartilhado em ambientes acolhedores.;Velas, chá quente e chuva na janela resumem o hygge.;aconchego | conforto;dinamarques | estilo de vida",
      'sobremesa;so-bre-me-sa;substantivo;"No espanhol, a conversa tranquila à mesa após terminar a refeição; em português, o doce servido ao final.";A sobremesa durou duas horas entre risadas e café.;conversa pos-refeicao;espanhol | cultura',
    ].join("\n"),
  },
  {
    id: "builtin-tech-en-pt",
    name: "Glossário Engenharia & IA (CSV ,)",
    fileName: "hibi-tech-glossary-en-pt.csv",
    description:
      "Termos técnicos de engenharia de software, sistemas distribuídos e IA em CSV padrão separado por vírgula (,).",
    sourceLang: "EN",
    targetLang: "PT-BR",
    delimiterLabel: "Vírgula (,)",
    rawCsv: [
      "term,reading,pos,definition,example,synonyms,tags",
      'idempotent,/ˌaɪ.dɛmˈpoʊ.tənt/,adjetivo,"Propriedade de uma operação que pode ser aplicada múltiplas vezes produzindo o mesmo resultado da primeira execução.","Requisicoes PUT devem ser idempotent para permitir retries seguros.","idempotente;repetível","api;arquitetura"',
      'debounce,/diːˈbaʊns/,verbo/substantivo,"Técnica que atrasa a execução de uma função até que o usuário pare de disparar eventos por um intervalo definido.","Aplicamos debounce de 750 ms na verificação ortográfica ao vivo.","atraso inteligente;supressao de rajada","frontend;performance"',
      'backpressure,/ˈbækˌprɛʃ.ər/,substantivo,"Mecanismo de controle de fluxo em que o consumidor sinaliza ao produtor para desacelerar quando o buffer está cheio.","O pipeline de streaming usa backpressure para evitar estouro de memória.","contrapressao;controle de fluxo","sistemas;streaming"',
      'sandbox,/ˈsænd.bɒks/,substantivo,"Ambiente de execução isolado que restringe permissões e impede acesso indevido ao sistema hospedeiro.","Cada plugin roda dentro de um Web Worker sandbox sem acesso ao DOM.","isolamento;caixa de areia","seguranca;plugins"',
      'semver,/ˈsɛm.vɜːr/,substantivo,"Versionamento Semântico no formato MAJOR.MINOR.PATCH para indicar compatibilidade retroativa.","O manifesto exige engines.hibi compatível com semver >=1.0.0 <2.0.0.","versionamento semantico","engenharia;releases"',
      'latency,/ˈleɪ.tən.si/,substantivo,"Tempo decorrido entre o envio de uma solicitação e o recebimento da primeira resposta.","O índice em memória reduz a latency de consulta para menos de 1 milissegundo.","latencia;tempo de resposta","performance;redes"',
      'sharding,/ˈʃɑːr.dɪŋ/,substantivo,"Particionamento horizontal de grandes volumes de dados em múltiplos nós independentes para escalabilidade.","O banco adotou sharding por região geográfica dos clientes.","particionamento horizontal","banco de dados;escala"',
      'hydration,/haɪˈdreɪ.ʃən/,substantivo,"Processo pelo qual o JavaScript no navegador anexa listeners e estado interativo sobre HTML já renderizado.","Evitar flash de tema garante uma hydration suave na primeira abertura.","hidratacao","frontend;web"',
      'mutex,/ˈmjuː.tɛks/,substantivo,"Primitiva de sincronização de exclusão mútua que garante acesso de apenas uma thread por vez a um recurso crítico.","Proteja o cache compartilhado usando um mutex leve.","trava mutua;lock","concorrencia;rust"',
      'webhook,/ˈwɛb.hʊk/,substantivo,"Chamada HTTP automática enviada por um servidor para uma URL configurada assim que um evento ocorre.","O repositório dispara um webhook ao publicar uma nova release no GitHub.","gancho http;callback remoto","integracoes;api"',
      'trie,/traɪ/,substantivo,"Árvore de prefixos usada em dicionários e autocompletar para localizar palavras compartilhando o mesmo início.","Estruturas como trie ou array ordenado aceleram buscas por prefixo em O(log N).","arvore de prefixos","algoritmos;busca"',
      'trigram,/ˈtraɪ.ɡræm/,substantivo,"Sequência contígua de três caracteres extraída de uma palavra para acelerar busca aproximada e tolerância a erros de digitação.","O índice por trigram encontra resultados mesmo com letras trocadas.","trigrama;n-grama","busca;nlp"',
    ].join("\n"),
  },
];

export function buildDictionaryRecordFromCsv(params: {
  id?: string;
  name: string;
  fileName: string;
  description?: string;
  sourceLang?: string;
  targetLang?: string;
  enabled?: boolean;
  builtIn?: boolean;
  rawCsv: string;
  format?: CsvFormatConfig;
}): OfflineCsvDictionaryRecord {
  const detected = detectCsvFormat(params.rawCsv);
  const format: CsvFormatConfig = params.format ?? {
    delimiterMode: detected.delimiterMode,
    delimiter: detected.delimiter,
    hasHeader: detected.hasHeader,
    columns: detected.suggestedMapping,
  };
  const parsed = parseOfflineDictEntries(params.rawCsv, format);
  const now = new Date().toISOString();
  const byteSize = new TextEncoder().encode(params.rawCsv).byteLength;

  return {
    id: params.id ?? `dict-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: params.name.trim() || params.fileName.replace(/\.[^.]+$/, "") || "CSV Dictionary",
    fileName: params.fileName.trim() || "dictionary.csv",
    description: params.description?.trim() ?? "",
    sourceLang: params.sourceLang?.trim() || "Auto",
    targetLang: params.targetLang?.trim() || "PT-BR",
    enabled: params.enabled !== false,
    builtIn: Boolean(params.builtIn),
    sourceFormat: "csv",
    format,
    rawCsv: params.rawCsv,
    parsedEntries: parsed.entries,
    headers: parsed.headers,
    entryCount: parsed.entries.length,
    byteSize,
    createdAt: now,
    updatedAt: now,
  };
}

export function buildDictionaryRecordFromXdxf(params: {
  id?: string;
  name?: string;
  fileName: string;
  description?: string;
  sourceLang?: string;
  targetLang?: string;
  enabled?: boolean;
  builtIn?: boolean;
  rawXdxf: string;
  compression?: XdxfCompressionFormat;
  preParsed?: XdxfParseResult;
}): OfflineCsvDictionaryRecord {
  const parsed =
    params.preParsed ??
    parseXdxfEntries(params.rawXdxf, {
      compression: params.compression ?? "none",
    });
  const now = new Date().toISOString();

  return {
    id: params.id ?? `xdxf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name:
      params.name?.trim() ||
      parsed.title ||
      params.fileName.replace(/\.(?:xdxf(?:\.(?:gz|dz|zip))?|dz|xml)$/i, "") ||
      "XDXF Dictionary",
    fileName: params.fileName.trim() || "dictionary.xdxf",
    description: params.description?.trim() || parsed.description || "",
    sourceLang: params.sourceLang?.trim() || parsed.sourceLang || "Auto",
    targetLang: params.targetLang?.trim() || parsed.targetLang || "PT-BR",
    enabled: params.enabled !== false,
    builtIn: Boolean(params.builtIn),
    sourceFormat: "xdxf",
    format: DEFAULT_XDXF_PLACEHOLDER_FORMAT,
    rawCsv: "",
    rawXdxf: params.rawXdxf,
    xdxfMeta: parsed.meta,
    parsedEntries: parsed.entries,
    headers: ["Headword", "Definition", "IPA", "POS", "Example", "Synonyms", "Tags"],
    entryCount: parsed.entries.length,
    byteSize: parsed.rawXmlBytes,
    createdAt: now,
    updatedAt: now,
  };
}

export function buildDictionaryRecordFromCommunity(params: {
  id?: string;
  name?: string;
  fileName: string;
  description?: string;
  sourceLang?: string;
  targetLang?: string;
  enabled?: boolean;
  builtIn?: boolean;
  parsed: CommunityDictParseResult;
}): OfflineCsvDictionaryRecord {
  const { parsed } = params;
  const now = new Date().toISOString();

  return {
    id: params.id ?? `${parsed.format}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name:
      params.name?.trim() ||
      parsed.title ||
      params.fileName.replace(/\.(?:zip|ifo|dsl(?:\.(?:dz|gz))?|xml(?:\.gz)?|json)$/i, "") ||
      `${parsed.format.toUpperCase()} Dictionary`,
    fileName: params.fileName.trim() || `dictionary.${parsed.format}`,
    description: params.description?.trim() || parsed.description || "",
    sourceLang: params.sourceLang?.trim() || parsed.sourceLang || "Auto",
    targetLang: params.targetLang?.trim() || parsed.targetLang || "Auto",
    enabled: params.enabled !== false,
    builtIn: Boolean(params.builtIn),
    sourceFormat: parsed.format,
    format: DEFAULT_XDXF_PLACEHOLDER_FORMAT,
    rawCsv: "",
    communityMeta: parsed.meta,
    parsedEntries: parsed.entries,
    headers: ["Headword", "Definition", "Reading", "POS", "Example", "Synonyms", "Tags"],
    entryCount: parsed.entries.length,
    byteSize: parsed.rawByteSize,
    createdAt: now,
    updatedAt: now,
  };
}

export function createDefaultStarterDictionaries(): OfflineCsvDictionaryRecord[] {
  const xdxfStarters = BUILTIN_OFFLINE_XDXF_PACKS.map((pack) =>
    buildDictionaryRecordFromXdxf({
      id: pack.id,
      name: pack.name,
      fileName: pack.fileName,
      description: pack.description,
      sourceLang: pack.sourceLang,
      targetLang: pack.targetLang,
      enabled: true,
      builtIn: true,
      rawXdxf: pack.rawXdxf,
    })
  );
  const csvStarters = BUILTIN_OFFLINE_CSV_PACKS.map((pack) =>
    buildDictionaryRecordFromCsv({
      id: pack.id,
      name: pack.name,
      fileName: pack.fileName,
      description: pack.description,
      sourceLang: pack.sourceLang,
      targetLang: pack.targetLang,
      enabled: true,
      builtIn: true,
      rawCsv: pack.rawCsv,
    })
  );
  return [...xdxfStarters, ...csvStarters];
}

function openOfflineDictDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function loadFallbackLocalStorage(): OfflineCsvDictionaryRecord[] | null {
  if (typeof window === "undefined" || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(LS_FALLBACK_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed as OfflineCsvDictionaryRecord[];
  } catch {
    return null;
  }
}

function saveFallbackLocalStorage(records: OfflineCsvDictionaryRecord[]): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    // Strip parsedEntries cache for CSV/XDXF (re-parseable from raw source), keep compact entries for community binary formats
    const compact = records.map((rec) => {
      const fmt = rec.sourceFormat ?? "csv";
      if (fmt === "csv" || fmt === "xdxf") {
        const { parsedEntries: _omit, ...rest } = rec;
        return rest;
      }
      return {
        ...rec,
        parsedEntries: rec.parsedEntries ? rec.parsedEntries.slice(0, 500) : undefined,
      };
    });
    window.localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(compact));
  } catch {
    // Ignore localStorage quota exceeded when large dictionaries live in IndexedDB
  }
}

export async function loadOfflineDictionariesFromStorage(): Promise<OfflineCsvDictionaryRecord[]> {
  const db = await openOfflineDictDb();
  if (db) {
    try {
      const records = await new Promise<OfflineCsvDictionaryRecord[]>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, "readonly");
        const store = tx.objectStore(IDB_STORE);
        const req = store.getAll();
        req.onsuccess = () => {
          const list = Array.isArray(req.result)
            ? (req.result as OfflineCsvDictionaryRecord[])
            : [];
          resolve(list);
        };
        req.onerror = () => reject(req.error);
      });
      db.close();
      if (records.length > 0) {
        return records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      }
      // First-time bootstrap: seed starter offline dictionaries (XDXF + CSV) & persist
      const starters = createDefaultStarterDictionaries();
      await saveAllOfflineDictionariesToStorage(starters);
      return starters;
    } catch {
      db.close();
    }
  }

  const fallback = loadFallbackLocalStorage();
  if (fallback && fallback.length > 0) return fallback;

  const starters = createDefaultStarterDictionaries();
  saveFallbackLocalStorage(starters);
  return starters;
}

export async function saveAllOfflineDictionariesToStorage(
  records: OfflineCsvDictionaryRecord[]
): Promise<void> {
  const db = await openOfflineDictDb();
  if (db) {
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        const store = tx.objectStore(IDB_STORE);
        store.clear();
        for (const rec of records) {
          store.put(rec);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return;
    } catch {
      db.close();
    }
  }
  saveFallbackLocalStorage(records);
}

export function formatOfflineBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
