import React, { createContext, useContext, useState, useEffect } from 'react';
import { Employee, Settings } from '../types';
import { api } from '../api';
import { ready, isShared, ownerToken, ownerLogout, claimDevice } from '../sync';
import { DEFAULT_STAFF, DEFAULT_SETTINGS } from '../data/defaultStaff';

interface AuthContextType {
  role: 'staff' | 'owner';
  currentStaff: Employee | null;
  employees: Employee[];
  isOwnerAuthenticated: boolean;
  ownerName: string;
  ownerModalOpen: boolean;
  setOwnerModalOpen: (open: boolean) => void;
  selectStaff: (employee: Employee, rememberOnDevice?: boolean) => Promise<string | null>;
  lockMessage: string;
  clearLockMessage: () => void;
  switchStaff: () => void;
  loginAsOwner: (password: string) => Promise<boolean>;
  logoutOwner: () => void;
  refreshEmployees: () => Promise<void>;
  loading: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [role, setRole] = useState<'staff' | 'owner'>('staff');
  const [currentStaff, setCurrentStaff] = useState<Employee | null>(null);
  const [employees, setEmployees] = useState<Employee[]>(DEFAULT_STAFF);
  const [isOwnerAuthenticated, setIsOwnerAuthenticated] = useState<boolean>(false);
  const [ownerName, setOwnerName] = useState<string>('Soham');
  const [ownerModalOpen, setOwnerModalOpen] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [lockMessage, setLockMessage] = useState<string>('');

  // Sends this phone back to the name list with the reason (another phone is set up for this person).
  const lockOut = (message: string) => {
    localStorage.removeItem('mp_remembered_staff_id');
    setCurrentStaff(null);
    setLockMessage(message || 'This phone is not set up for you. Ask the owner to reset your phone.');
  };

  const refreshEmployees = async () => {
    try {
      const [list, settings] = await Promise.all([
        api.getEmployees().catch(() => DEFAULT_STAFF),
        api.getSettings().catch(() => DEFAULT_SETTINGS)
      ]);
      const finalList = list && list.length > 0 ? list : DEFAULT_STAFF;
      setEmployees(finalList);
      if (settings?.owner_name) {
        setOwnerName(settings.owner_name);
      }

      // Check owner authentication in localStorage
      const savedOwner = localStorage.getItem('mp_owner_authenticated');
      if (savedOwner === 'true') {
        setIsOwnerAuthenticated(true);
      }

      // Check remembered staff in localStorage
      const savedStaffId = localStorage.getItem('mp_remembered_staff_id');
      if (savedStaffId) {
        const found = finalList.find((e) => e.id === Number(savedStaffId));
        if (found) {
          setCurrentStaff(found);
        }
      }
    } catch (err) {
      console.error('Failed to initialize auth state:', err);
      setEmployees(DEFAULT_STAFF);
    } finally {
      setLoading(false);
    }
  };

  // A remembered staff member stays signed in, unless the owner has since reset this phone.
  const checkRememberedPhone = async () => {
    const savedId = Number(localStorage.getItem('mp_remembered_staff_id') || 0);
    if (!savedId) return;
    const res = await claimDevice(savedId, true);
    if (!res.ok && Number(localStorage.getItem('mp_remembered_staff_id') || 0) === savedId) {
      lockOut(res.message || '');
    }
  };

  useEffect(() => {
    refreshEmployees();
    // When another phone changes the staff list, show it here too.
    const onSync = () => {
      refreshEmployees();
      checkRememberedPhone();
    };
    window.addEventListener('mp-sync', onSync);
    // With the shared store, the owner must have a server login; an old local-only login is cleared.
    const onLocked = (e: Event) => lockOut(String((e as CustomEvent).detail || ''));
    window.addEventListener('mp-locked', onLocked);
    ready().then(async () => {
      if (isShared() && !ownerToken() && localStorage.getItem('mp_owner_authenticated') === 'true') {
        localStorage.removeItem('mp_owner_authenticated');
        setIsOwnerAuthenticated(false);
        setRole('staff');
      }
      await checkRememberedPhone();
    });
    return () => {
      window.removeEventListener('mp-sync', onSync);
      window.removeEventListener('mp-locked', onLocked);
    };
  }, []);

  // Staff stay signed in on their phone (closing the browser does not end anything), and the phone
  // is tied to them so nobody can check in for them from another phone.
  const selectStaff = async (employee: Employee): Promise<string | null> => {
    const res = await claimDevice(employee.id);
    if (!res.ok) return res.message || 'This phone is not set up for you.';
    setLockMessage('');
    setCurrentStaff(employee);
    setRole('staff');
    localStorage.setItem('mp_remembered_staff_id', String(employee.id));
    return null;
  };

  const switchStaff = () => {
    setCurrentStaff(null);
    localStorage.removeItem('mp_remembered_staff_id');
  };

  const loginAsOwner = async (password: string): Promise<boolean> => {
    try {
      const res = await api.ownerLogin(password);
      if (res.authenticated) {
        setIsOwnerAuthenticated(true);
        setRole('owner');
        setOwnerModalOpen(false);
        localStorage.setItem('mp_owner_authenticated', 'true');
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  const logoutOwner = () => {
    ownerLogout();
    setIsOwnerAuthenticated(false);
    localStorage.removeItem('mp_owner_authenticated');
    setRole('staff');
  };

  return (
    <AuthContext.Provider
      value={{
        role,
        currentStaff,
        employees,
        isOwnerAuthenticated,
        ownerName,
        ownerModalOpen,
        setOwnerModalOpen,
        selectStaff,
        lockMessage,
        clearLockMessage: () => setLockMessage(''),
        switchStaff,
        loginAsOwner,
        logoutOwner,
        refreshEmployees,
        loading
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
