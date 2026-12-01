// Página provisória: será substituída pelo redirecionamento para /entrar,
// /painel ou /portal quando a autenticação existir.
export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-3 px-6">
      <h1 className="text-2xl font-semibold text-brand">Recjota</h1>
      <p className="text-slate-600">
        O sistema está em construção. Em breve você poderá entrar com seu e-mail e senha por aqui.
      </p>
    </main>
  );
}
