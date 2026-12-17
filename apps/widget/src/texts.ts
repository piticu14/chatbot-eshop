import type { Availability } from '@eshop-chat/contracts';
import type { Activity } from './types.ts';

const cs = {
  title: 'AI asistent',
  openChat: 'Otevřít chat s AI asistentem',
  closeChat: 'Zavřít chat',
  newConversation: 'Nová konverzace',
  intro: (shop: string) =>
    `Dobrý den, jsem AI asistent obchodu ${shop}. Odpovídám podle informací z tohoto webu a mohu se mýlit.`,
  notice: 'Nepište sem platební ani jiné citlivé údaje.',
  privacy: 'Ochrana osobních údajů',
  placeholder: 'Napište dotaz…',
  inputLabel: 'Váš dotaz',
  send: 'Odeslat',
  stop: 'Zastavit odpověď',
  you: 'Vy',
  thinking: 'Asistent odpovídá…',
  stopped: 'Odpověď byla zastavena.',
  failed: 'Odpověď se nepodařilo načíst.',
  busy: 'Teď je tu hodně dotazů. Zkuste to prosím za chvíli.',
  paused: 'Asistent teď nemůže odpovídat. S dotazem se prosím obraťte přímo na obchod.',
  timeout: 'Odpověď trvala příliš dlouho.',
  activity: {
    searching_products: 'Hledám v katalogu…',
    checking_product: 'Ověřuji produkt…',
    searching_pages: 'Hledám v informacích obchodu…',
  } satisfies Record<Activity, string>,
  challenge: 'Kvůli ochraně před zneužitím prosím potvrďte, že nejste robot.',
  retry: 'Zkusit znovu',
  connecting: 'Připojuji…',
  connectionFailed: 'Chat se nepodařilo připojit.',
  unavailable: 'Chat teď není k dispozici.',
  helpful: 'Užitečná odpověď',
  notHelpful: 'Neužitečná odpověď',
  sources: 'Zdroje',
  products: 'Produkty',
  addToCart: 'Do košíku',
  originalPrice: 'Původní cena',
  contact: 'Kontaktovat člověka',
  noContact: 'Kontakt najdete na stránkách obchodu.',
  conversationId: 'Číslo konverzace',
  expired: 'Předchozí konverzace vypršela. Asistent si ji už nepamatuje.',
  availability: {
    in_stock: 'Skladem',
    out_of_stock: 'Není skladem',
    preorder: 'Předobjednávka',
    unknown: 'Dostupnost ověřte v obchodě',
  } satisfies Record<Availability, string>,
};

export type Texts = typeof cs;

const en: Texts = {
  title: 'AI assistant',
  openChat: 'Open chat with the AI assistant',
  closeChat: 'Close chat',
  newConversation: 'New conversation',
  intro: (shop) =>
    `Hello, I am the AI assistant of ${shop}. I answer from the information on this website and can make mistakes.`,
  notice: 'Please do not enter payment or other sensitive details.',
  privacy: 'Privacy policy',
  placeholder: 'Type your question…',
  inputLabel: 'Your question',
  send: 'Send',
  stop: 'Stop the answer',
  you: 'You',
  thinking: 'The assistant is answering…',
  stopped: 'The answer was stopped.',
  failed: 'The answer could not be loaded.',
  busy: 'There are many questions right now. Please try again in a moment.',
  paused: 'The assistant cannot answer right now. Please contact the shop directly.',
  timeout: 'The answer took too long.',
  activity: {
    searching_products: 'Searching the catalogue…',
    checking_product: 'Checking the product…',
    searching_pages: "Searching the shop's information…",
  },
  challenge: 'To protect the chat from misuse, please confirm you are not a robot.',
  retry: 'Try again',
  connecting: 'Connecting…',
  connectionFailed: 'The chat could not connect.',
  unavailable: 'The chat is not available right now.',
  helpful: 'Helpful answer',
  notHelpful: 'Unhelpful answer',
  sources: 'Sources',
  products: 'Products',
  addToCart: 'Add to cart',
  originalPrice: 'Original price',
  contact: 'Contact a person',
  noContact: "You can find contact details on the shop's website.",
  conversationId: 'Conversation number',
  expired: 'The previous conversation expired. The assistant no longer remembers it.',
  availability: {
    in_stock: 'In stock',
    out_of_stock: 'Out of stock',
    preorder: 'Pre-order',
    unknown: 'Check availability in the shop',
  },
};

/** Czech for Czech and Slovak pages, English for everything else (D-07). */
export function textsFor(locale: string): Texts {
  return /^(cs|sk)\b/i.test(locale) ? cs : en;
}
