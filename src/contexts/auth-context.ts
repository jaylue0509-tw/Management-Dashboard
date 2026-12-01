import { createContext, useContext } from 'react';

export interface User {
  sub: string; // username
  role: 'admin' | 'manager' | 'beauty_director';
  name: string;
  nickname?: string;
  department?: string;
  supervisor?: string;
  assigned_stores: string[];
  must_change_password?: boolean;
}

export interface AuthContextType {
  user: User | null;
  token: string | null;
  login: (token: string, user: User) => void;
  logout: () => void;
  updateUser: (updated: Partial<User>) => void;
}

export const AuthContext = createContext<AuthContextType | undefined>(undefined);

/**
 * 取得目前登入驗證狀態與操作方法
 */
export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
