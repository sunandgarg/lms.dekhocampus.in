import { useState, useEffect, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { api } from '@/integrations/api/client';
import { Mail, Lock, LogIn, Loader2, AlertCircle, RefreshCw, ShieldCheck } from 'lucide-react';
import logo from '@/assets/logo.png';

const Auth = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const location = useLocation();

  const from = (location.state as { from?: { pathname: string } })?.from?.pathname || '/';

  const checkExistingSession = useCallback(async () => {
    try {
      const { data: { session }, error } = await api.auth.getSession();
      if (error) {
        console.error('Session check error:', error);
      }
      if (session?.user) {
        navigate(from, { replace: true });
      }
    } catch (err) {
      console.error('Session check failed:', err);
    } finally {
      setCheckingSession(false);
    }
  }, [navigate, from]);

  useEffect(() => {
    let mounted = true;

    const { data: { subscription } } = api.auth.onAuthStateChange(
      (event, session) => {
        if (!mounted) return;
        if (session?.user) {
          navigate(from, { replace: true });
        }
        setCheckingSession(false);
      }
    );

    checkExistingSession();

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [navigate, from, checkExistingSession]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    
    if (!email?.trim()) { setError('Please enter your email address'); return; }
    if (!password) { setError('Please enter your password'); return; }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) { setError('Please enter a valid email address'); return; }
    if (password.length < 6) { setError('Password must be at least 6 characters'); return; }

    setLoading(true);
    try {
      const { error: signInError } = await api.auth.signInWithPassword({
        email: email.trim().toLowerCase(), 
        password 
      });
      
      if (signInError) {
        if (signInError.message.includes('Invalid login credentials')) {
          setError('Invalid email or password. Please try again.');
        } else if (signInError.message.includes('rate limit')) {
          setError('Too many login attempts. Please try again later.');
        } else if (signInError.message.includes('Email not confirmed')) {
          setError('Your account is not active yet. Please contact admin.');
        } else {
          setError(signInError.message);
        }
      }
    } catch {
      setError('An unexpected error occurred. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleRetry = () => {
    setError(null);
    setCheckingSession(true);
    checkExistingSession();
  };

  if (checkingSession) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-4">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
        <p className="text-sm text-muted-foreground">Loading...</p>
      </div>
    );
  }

  return (
    <div className="grid min-h-screen bg-background lg:grid-cols-2">
      <section className="relative hidden min-h-screen flex-col justify-between overflow-hidden bg-[#17172e] p-12 text-white lg:flex xl:p-16">
        <div className="absolute -right-32 top-20 h-96 w-96 rounded-full bg-violet-500/25 blur-3xl" aria-hidden="true" />
        <div className="absolute -bottom-32 -left-24 h-96 w-96 rounded-full bg-indigo-400/20 blur-3xl" aria-hidden="true" />
        <div className="relative flex items-center gap-3"><span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white p-2"><img src={logo} alt="" className="max-h-full max-w-full object-contain" /></span><span className="text-lg font-bold">DekhoCampus</span></div>
        <div className="relative max-w-xl">
          <span className="mb-6 inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-4 py-2 text-xs font-semibold tracking-wide text-violet-100"><ShieldCheck className="h-4 w-4" /> YOUR TEAM WORKSPACE</span>
          <h1 className="font-display text-5xl font-bold leading-[1.05] tracking-tight xl:text-6xl">Every lead.<br /><span className="text-[#b7a8ff]">One clear place.</span></h1>
          <p className="mt-6 max-w-md text-lg leading-relaxed text-white/65">Track enquiries, manage university delivery and keep your team moving from a single workspace.</p>
          <div className="mt-12 grid max-w-lg grid-cols-2 gap-3 text-sm"><div className="rounded-2xl border border-white/15 bg-white/5 p-4"><span className="mb-3 block text-2xl text-[#b7a8ff]">01</span>Capture and organise</div><div className="rounded-2xl border border-white/15 bg-white/5 p-4"><span className="mb-3 block text-2xl text-[#b7a8ff]">02</span>Send and follow up</div></div>
        </div>
        <p className="relative text-xs text-white/45">DekhoCampus · Lead operations</p>
      </section>
      <section className="flex min-h-screen items-center justify-center px-5 py-12 sm:px-10">
        <div className="w-full max-w-md">
          <div className="mb-9 lg:hidden"><img src={logo} alt="DekhoCampus" className="h-11 w-auto" /></div>
          <span className="lms-wordmark">WELCOME BACK</span>
          <h2 className="mt-2 font-display text-4xl font-bold tracking-tight text-foreground">Sign in to your space<span className="text-primary">.</span></h2>
          <p className="mt-3 mb-9 text-sm text-muted-foreground">Pick up where your team left off.</p>

          {error && (
            <div className="mb-6 p-4 bg-destructive/10 border border-destructive/20 rounded-lg flex items-start gap-3">
              <AlertCircle className="h-5 w-5 text-destructive flex-shrink-0 mt-0.5" />
              <div className="flex-1">
                <p className="text-sm text-destructive">{error}</p>
              </div>
              <button type="button" onClick={() => setError(null)} className="text-destructive hover:text-destructive/80">×</button>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-5">
                <div>
                  <label className="block text-sm font-medium text-foreground mb-2">Email</label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground" />
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => { setEmail(e.target.value); setError(null); }}
                      placeholder="Enter your email"
                      className="input-field pl-11"
                      autoComplete="email"
                      disabled={loading}
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-foreground mb-2">Password</label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground" />
                    <input
                      type="password"
                      value={password}
                      onChange={(e) => { setPassword(e.target.value); setError(null); }}
                      placeholder="Enter your password"
                      className="input-field pl-11"
                      autoComplete="current-password"
                      disabled={loading}
                    />
                  </div>
                </div>

                <button type="submit" disabled={loading} className="btn-primary flex min-h-12 w-full items-center justify-center gap-2 rounded-[0.9rem]">
                  {loading ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <>
                      <LogIn className="h-5 w-5" />
                      Sign in
                    </>
                  )}
                </button>
              </form>

          <div className="mt-8 border-t pt-5 text-center">
            <button
              type="button"
              onClick={handleRetry}
              className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 mx-auto"
            >
              <RefreshCw className="h-3 w-3" />
              Refresh connection
            </button>
          </div>

          <p className="mt-3 text-center text-xs text-muted-foreground">Need access or a password change? Contact your admin.</p>
        </div>
      </section>
    </div>
  );
};

export default Auth;
